"""Read a disposable database with the installed source collector before and after credential rotation."""
import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from uuid import uuid4
from contextlib import ExitStack
from database_recovery_schedule import RecoverySchedule
from database_fixtures import cockroachdb, mongodb, mssql, tidb


def command(*args, **kwargs):
    return subprocess.run(args, text=True, check=True, **kwargs)


kind = sys.argv[1]
# Compatible products share a collector plan. Verify the actual server before using it.
compatibility = {
    "mariadb": ("mysql", "mariadb:11.4@sha256:3142de550b6cd60c30636e2b260eb2f923fe10a5675e88dc86a8ea09eacda8c5"),
    "percona": ("mysql", "percona/percona-server:8.4@sha256:e95917e6dc1242a773e35a1d93f2ede275c9b48eab4354c446d64cefe6bb79be"),
    "timescaledb": ("postgres", "timescale/timescaledb:2.19.3-pg17@sha256:4c16bc1477e87128710e9846fd3f41aa961fce94a6f5d24c4825947ff706b8af"),
}
engine = compatibility[kind][0] if kind in compatibility else kind
pg = engine == "postgres"
server_version = None
extra = {"mssql":mssql, "tidb":tidb, "mongodb":mongodb, "cockroachdb":cockroachdb}
engines = {
    "mssql": (None, "5.1.3", "b5ea17b1-f170-46dc-bc31-cc744ca984c1", None),
    "tidb": (None, "0.3.5", "0dad1a35-ccf8-4d03-b73e-6788c00b13ae", None),
    "cockroachdb": (None, "0.2.5", "9fa5862c-da7c-11eb-8d19-0242ac130003", None),
    "mongodb": (None, "3.0.2", "b2e713cd-cc36-4c0a-b5bd-b47cb8a0561e", None),
    "postgres": ("postgres:17", "3.8.11", "decd338e-5647-4c0b-adf4-da0e75f5a750", "POSTGRES_PASSWORD"),
    "mysql": ("mysql:8.4", "3.53.10", "435bb9a5-7887-4809-aa58-28c27df0d7ad", "MYSQL_ROOT_PASSWORD"),
    "clickhouse": ("clickhouse/clickhouse-server:25.8", "0.4.0", "bad83517-5e54-4a3d-9b53-63e85fbd4d7c", "CLICKHOUSE_PASSWORD")
}
db_image, version, definition, password_env = engines[engine]
if kind in compatibility:
    db_image = compatibility[kind][1]
if kind == "mariadb":
    password_env = "MARIADB_ROOT_PASSWORD"
source = "airbyte/source-" + kind
network = "regpilot-" + kind
instance = "evidence-" + kind
admin, first, second = [secrets.token_hex(20) for _ in range(3)]
native = engine in ("postgres", "mysql", "mssql", "clickhouse")
if native:
    sys.path.insert(0, str(Path("public/database-bridge").resolve()))
    from native_sql import plan_for
    collection_plan = plan_for(engine)
    source = "regpilot/sql-" + engine
    definition, version, digest = (collection_plan[key] for key in ("definitionId", "version", "artifactDigest"))
else:
    command("docker", "pull", source + ":" + version, stdout=subprocess.DEVNULL)
    digests = json.loads(command("docker", "image", "inspect", "--format", "{{json .RepoDigests}}", source + ":" + version,
                                 capture_output=True).stdout)
    digest = next(d.split("@")[1] for d in digests if d.startswith(source + "@"))
    collection_plan = {"format": "regpilot-airbyte-source-v1", "image": source, "version": version,
                       "definitionId": definition, "artifactDigest": digest}
command("docker", "network", "create", network)
stack = ExitStack()
try:
    if kind in extra:
        config_for, rotate = stack.enter_context(extra[kind](network,instance,first,second))
    else:
        os.environ[password_env] = admin
        admin_options = ["-e","CLICKHOUSE_USER=fixture_admin","-e","CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT=1"] if kind == "clickhouse" else []
        command("docker", "run", "-d", "--name", instance, "--network", network,
                "-e", password_env, *admin_options, db_image)
        cli = (["psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1"] if pg else ["mysql", "-uroot"])
        if kind == "mariadb":
            cli = ["mariadb", "-uroot"]
        if kind == "clickhouse":
            cli = ["clickhouse-client", "--user", "fixture_admin", "--multiquery"]
        def query(sql, check=True):
            # Pass credentials via environment, SQL over stdin. Never print credential-bearing SQL.
            env = dict(os.environ, MYSQL_PWD=admin, CLICKHOUSE_PASSWORD=admin)
            completed = subprocess.run(["docker", "exec", "-i", "-e", "MYSQL_PWD", "-e", "CLICKHOUSE_PASSWORD", instance, *cli],
                                  input=sql, env=env, text=True, capture_output=True)
            if check and completed.returncode:
                codes = re.findall(r"\(([A-Z_]{4,80})\)|(?:Code:|ERROR) (\d+)", completed.stderr)
                raise RuntimeError("Fixture SQL failed (%s): %s" % (completed.returncode, codes))
            return completed
        for attempt in range(90):
            if query("select 1;", False).returncode == 0 and (engine != "mysql" or
                    subprocess.run(["docker","exec",instance,"mariadb-admin" if kind == "mariadb" else "mysqladmin","--protocol=tcp","ping"],capture_output=True).returncode == 0):
                break
            time.sleep(2)
        if kind in ("mariadb", "percona"):
            identity = query("SELECT VERSION(), @@version_comment;").stdout
            if kind not in identity.lower():
                raise RuntimeError(f"The server did not identify itself as {kind}.")
            server_version = identity.strip().splitlines()[-1]
        if kind == "timescaledb":
            query("CREATE EXTENSION IF NOT EXISTS timescaledb;")
            identity = query("SELECT extversion FROM pg_extension WHERE extname='timescaledb';").stdout
            if not re.search(r"(?m)^\s*2\.19\.3\s*$", identity):
                raise RuntimeError("The selected TimescaleDB extension was not active.")
            server_version = "2.19.3"
        if pg:
            query("CREATE TABLE release_gate(id int primary key, decision text); CREATE USER source_reader PASSWORD '" + first +
                  "'; GRANT SELECT ON release_gate TO source_reader; INSERT INTO release_gate VALUES(1,'accepted'),(2,'accepted'),(3,'hold');")
            if kind == "timescaledb":
                query("SELECT create_hypertable('release_gate','id',chunk_time_interval => 1000,migrate_data => true);")
                exists = query("SELECT hypertable_name FROM timescaledb_information.hypertables WHERE hypertable_name='release_gate';")
                if not re.search(r"(?m)^\s*release_gate\s*$", exists.stdout):
                    raise RuntimeError("The monitored table was not a TimescaleDB hypertable.")
            cfg = {"host": instance, "port": 5432, "database": "postgres", "schemas": ["public"], "username": "source_reader",
                   "tunnel_method": {"tunnel_method": "NO_TUNNEL"}, "replication_method": {"method": "Standard"},
                   "ssl_mode": {"mode": "disable"}}
        elif engine == "mysql":
            query("CREATE DATABASE evidence; CREATE TABLE evidence.release_gate(id int primary key, decision varchar(32)); "
                  "CREATE USER 'source_reader'@'%' IDENTIFIED BY '" + first +
                  "'; GRANT SELECT ON evidence.* TO 'source_reader'@'%'; INSERT INTO evidence.release_gate VALUES(1,'accepted'),(2,'accepted'),(3,'hold');")
            cfg = {"host": instance, "port": 3306, "database": "evidence", "username": "source_reader",
                   "replication_method": {"method": "STANDARD"}, "ssl_mode": {"mode": "preferred"}}
        else:
            query("CREATE DATABASE evidence; CREATE TABLE evidence.release_gate(id UInt32, decision String) ENGINE=MergeTree ORDER BY id; "
                  "CREATE USER source_reader IDENTIFIED WITH sha256_password BY '" + first +
                  "'; GRANT SELECT ON evidence.* TO source_reader; INSERT INTO evidence.release_gate VALUES(1,'accepted'),(2,'accepted'),(3,'hold');")
            cfg = {"host":instance, "port":8123, "database":"evidence", "username":"source_reader", "ssl":False}
        def config_for(password):
            return {**cfg,"password":password}
    if native:
        source_config = config_for
        address = command("docker", "inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
                          instance, capture_output=True).stdout.strip()
        def config_for(password):
            settings = source_config(password)
            return {**{key: settings[key] for key in ("port", "database", "username", "password", "schemas") if key in settings},
                    "host": address, "transport": "private-network"}
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        plan, config = folder / "plan.json", folder / "config.json"
        plan.write_text(json.dumps(collection_plan))
        config.write_text(json.dumps(config_for(first)))
        command_base = [sys.executable, "public/database-bridge/collect.py", "--config", str(config), "--plan", str(plan),
                        "--digest", digest, "--network", network]
        access = command(*command_base, "--check-access", capture_output=True)
        assert json.loads(access.stdout) == {"access":"confirmed"}
        streams = json.loads(command(*command_base, "--list-streams", capture_output=True).stdout)
        matches = [stream for stream in streams if stream["stream"] == "release_gate" and "decision" in stream["fields"]]
        assert len(matches) == 1, "Expected one release gate stream with the configured field"
        qualifier = ["--namespace", matches[0]["namespace"]] if matches[0]["namespace"] is not None else []
        control = str(uuid4())
        test_file = folder / "source-test.json"
        test_file.write_text(json.dumps({"format":"regpilot-source-test-v1","definitionId":definition,
            "version":version,"name":"Release decision","remediationDays":7,"stream":"release_gate","namespace":matches[0]["namespace"],
            "resourcePointer":"/_id" if kind == "mongodb" else "/id","instance":"fixture-" + kind,
            "pointer":"/decision","expected":'"accepted"',"control":control}))
        def read(label):
            receipt = folder / (label + ".json")
            result = subprocess.run([*command_base, "--test-definition", str(test_file), "--output", str(receipt)],
                                    capture_output=True, text=True)
            if label == "retired":
                assert result.returncode and not receipt.exists(), "Retired credential must not produce a receipt"
                return
            if result.returncode:
                raise RuntimeError(label + ": " + result.stderr.strip())
            envelope = json.loads(receipt.read_text())
            assert envelope["body"]["controlId"] == control and len(envelope["body"]["checks"]) >= 3
            assert first not in receipt.read_text() and second not in receipt.read_text()
            return json.loads(result.stdout)
        schedule = RecoverySchedule(folder, plan, config, digest, network, test_file)
        old = read("before")
        assert old == {"rows": 3, "status": "FAIL", "counts": {"matched": 2, "different": 1, "missing": 0}}, old
        if kind == "postgres":
            band = command(*command_base, "--stream","release_gate",*qualifier,"--pointer","/id","--minimum","1","--maximum","2",
                           "--control",control,"--output",str(folder/"range.json"),capture_output=True)
            assert json.loads(band.stdout) == {"rows":3,"status":"FAIL","counts":{"matched":2,"different":1,"missing":0,"invalid":0}}
        schedule.collect("READ")
        if kind in extra:
            rotate()
        elif pg:
            query("UPDATE release_gate SET decision='accepted' WHERE id=3; ALTER USER source_reader PASSWORD '" + second + "';")
        elif engine == "mysql":
            query("UPDATE evidence.release_gate SET decision='accepted' WHERE id=3; ALTER USER 'source_reader'@'%' IDENTIFIED BY '" + second + "';")
        else:
            query("ALTER TABLE evidence.release_gate UPDATE decision='accepted' WHERE id=3 SETTINGS mutations_sync=1; "
                  "ALTER USER source_reader IDENTIFIED WITH sha256_password BY '" + second + "';")
        read("retired")
        schedule.collect("FAILED")
        config.write_text(json.dumps(config_for(second)))
        renewed = read("renewed")
        assert renewed == {"rows": 3, "status": "PASS", "counts": {"matched": 3, "different": 0, "missing": 0}}, renewed
        schedule.collect("READ")
        schedule.report(source,version,digest)
        envelopes = [json.loads((folder / name).read_text()) for name in ("before.json","renewed.json")]
        Path("database-acceptance-envelopes.json").write_text(json.dumps(envelopes))
        report = {"source": source, "version": version, "digest": digest, "before": old, "retiredCredentialRejected": True,
                  "renewed": renewed, "scope": "Disposable CI database"}
        if kind in compatibility:
            report.update(serverProduct=kind, serverVersion=server_version, serverImage=db_image)
        Path("live-" + kind + "-evidence.json").write_text(json.dumps(report, indent=2))
        print(json.dumps(report))
        if kind == "postgres":
            from stock_monitor_cadence import check_cadence
            check_cadence(folder, plan, config, digest, network, query, config_for)
finally:
    stack.close()
    subprocess.run(["docker", "rm", "-f", instance], capture_output=True)
    subprocess.run(["docker", "network", "rm", network], capture_output=True)
