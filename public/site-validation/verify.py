"""Verify a customer cold-chain inspection ZIP against the exact digest from its authenticated download."""
import argparse
import base64
import csv
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
import io
import hashlib
import json
from pathlib import Path
import re
import sys
from zipfile import ZipFile, BadZipFile


def require(condition, message):
    if not condition:
        raise ValueError(message)


def number(value):
    try:
        result = Decimal(str(value))
    except InvalidOperation as exc:
        raise ValueError("Invalid numeric temperature evidence.") from exc
    require(result.is_finite(), "Invalid numeric temperature evidence.")
    return result


def csv_rows(archive, entry, columns, maximum):
    with archive.open(entry) as raw, io.TextIOWrapper(raw, encoding="utf-8", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        require(next(reader, None) == columns, "Temperature CSV columns differ from the export format.")
        rows = []
        for row in reader:
            require(len(row) == len(columns) and len(rows) < maximum, "Malformed or oversized temperature CSV.")
            rows.append(row)
    return rows


def utc_time(value):
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    require(parsed.utcoffset() == timedelta(0), "Temperature timestamps must be UTC.")
    return parsed


def observed_points(points):
    readings = {}
    failed = set()
    for point in points:
        at = utc_time(point["at"])
        readings.setdefault(at, set()).add(number(point["celsius"]))
        require(point["status"] in ("PASS", "FAIL"), "Unrecognised temperature status.")
        if point["status"] == "FAIL":
            failed.add(at)
    times = sorted(readings)
    values = [v for group in readings.values() for v in group]
    gaps = [(b-a).total_seconds() for a, b in zip(times, times[1:])]
    return {"distinctSampleTimes": len(times), "outOfLimitSampleTimes": len(failed),
            "conflictingSampleTimes": sum(len(group) > 1 for group in readings.values()),
            "firstSampleUtc": times[0].isoformat() if times else None,
            "lastSampleUtc": times[-1].isoformat() if times else None,
            "minimumCelsius": str(min(values)) if values else None, "maximumCelsius": str(max(values)) if values else None,
            "largestObservedGapSeconds": max(gaps, default=None)}


def verify_temperatures(archive, packet, excursion, require_history):
    history = excursion.get("history")
    receipt = excursion["receiptId"]
    links = [r for r in packet.get("temperatureReadings", []) if r["receiptId"] == receipt]
    if history is None:
        require(not links and not require_history, "No retained temperature history for the approved excursion.")
        return {"state": "UNAVAILABLE"}
    require(len(links) == 1 and links[0]["caseId"] == excursion["caseId"],
            "Temperature history does not resolve to the approved case and review receipt.")
    link = links[0]
    require(link["entry"] == f"temperature-{receipt}.csv", "Unexpected temperature evidence entry.")
    rows = csv_rows(archive, link["entry"], ["Sample UTC", "Temperature (C)", "Within approved limits", "Collection ID", "Result SHA-256"], 101)
    points = history["points"]
    require(len(rows) == len(points), "Temperature reading count differs from the reviewed history.")
    for row, point in zip(rows, points):
        require(row[0] == point["at"] and number(row[1]) == number(point["celsius"]) and
                row[2:] == [point["status"], point["runId"], point["resultHash"]], "Temperature reading differs from the reviewed history.")
    window = history.get("hourlyTemperature")
    require(bool(points) or (window and window["hours"]), "Temperature history has no observations.")
    require(("rangesEntry" in link) == (window is not None), "Hourly range attachment differs from the reviewed history.")
    result = {"state": "VERIFIED", "readings": len(points), "historyLimited": history["limited"], "hourlyRanges": 0, "pointObservations": observed_points(points)}
    if window is not None:
        require(window.get("instrumentSerial", excursion["serial"]) == excursion["serial"] and
                link["rangesEntry"] == f"hourly-ranges-{receipt}.csv", "Hourly ranges refer to a different instrument or receipt.")
        ranges = csv_rows(archive, link["rangesEntry"], ["Hour start UTC", "Hour end UTC (exclusive)", "Minimum Celsius", "Maximum Celsius", "Reported samples"], 24)
        require(len(ranges) == len(window["hours"]), "Hourly range count differs from the reviewed history.")
        starts = set()
        for row, hour in zip(ranges, window["hours"]):
            start = utc_time(hour["start"])
            require(start not in starts and not (start.minute or start.second or start.microsecond) and
                    type(hour["samples"]) is int and hour["samples"] > 0 and
                    number(hour["minimum"]) <= number(hour["maximum"]), "Invalid or duplicate hourly instrument range.")
            starts.add(start)
            end = (start + timedelta(hours=1)).astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            require(row[:2] == [hour["start"], end] and number(row[2]) == number(hour["minimum"]) and
                    number(row[3]) == number(hour["maximum"]) and row[4] == str(hour["samples"]),
                    "Hourly range differs from the reviewed instrument evidence.")
        result.update(hourlyRanges=len(ranges), sourceReportedComplete=window["complete"],
                      rangeReportedSamples=sum(hour["samples"] for hour in window["hours"]))
    return result


def verify_executed_tests(site, sources):
    criteria = site["protocol"]["criteria"]
    results = {r["step"]: r for r in site["results"]}
    require(criteria and len({c["step"] for c in criteria}) == len(criteria) and
            len(results) == len(site["results"]), "Missing or ambiguous protocol steps.")
    require(site["participant"] and site["reviews"] and all(r["decision"] == "ACCEPT" and
            r["actor"] and r["actor"] != site["participant"] for r in site["reviews"]),
            "The executed protocol lacks an independent acceptance.")
    review_files = {f["id"]: f for f in site["testFiles"]}
    trace = []
    for criterion in criteria:
        step = criterion["step"]
        result = results.get(step)
        require(result and result["outcome"] == "PASS", "A planned test lacks a passing result.")
        evidence = review_files.get(result["evidenceId"])
        original = sources.get(result["evidenceId"])
        require(evidence and original and evidence["sha256"] == original["sha256"] and
                "executed-test/" + step in original["roles"] and evidence["uploadedById"] and
                evidence["reviewerId"] and evidence["reviewerId"] != evidence["uploadedById"],
                "An executed test lacks its independently reviewed original.")
        trace.append({"step": step, "expected": criterion["expected"], "observed": result["notes"],
                      "outcome": result["outcome"], "evidenceId": evidence["id"], "sha256": evidence["sha256"]})
    return trace


def inspect(path, digest, release, site_name, serial, stock, require_history=False, intended_use=None, configuration=None):
    require(path.stat().st_size <= 40*1024**2, "Inspection file exceeds the supported size.")
    match=re.fullmatch(r"sha-256=:([A-Za-z0-9+/]{43}=):",digest)
    expected=base64.b64decode(match[1]).hex() if match else digest.lower()
    require(re.fullmatch(r"[a-f0-9]{64}",expected) and hashlib.sha256(path.read_bytes()).hexdigest()==expected,
            "The ZIP differs from the trusted workspace download digest.")
    with ZipFile(path) as archive:
        files=archive.infolist()
        require(len(files)<=500 and len({f.filename for f in files})==len(files)
                and sum(f.file_size for f in files)<40*1024**2,"Duplicate or oversized ZIP entries.")
        packet=json.loads(archive.read("site-inspection.json"), parse_float=Decimal)
        site=packet["site"];protocol=site["protocol"];supplier=packet["supplier"]
        require(packet["format"]=="regpilot-site-inspection-v1" and site["status"]=="APPROVED_FOR_SITE_USE" and not site["blockers"],
                "The workspace has not recorded a current site approval.")
        require(protocol["environment"]=="PROTECTED_PILOT" and protocol["site"]==site_name and protocol["intendedUse"]
                and protocol["release"]==site["currentRelease"]==site["finishRelease"]==supplier["revision"]==release,
                "The site or release differs from the assessor's expected scope.")
        if intended_use is not None:
            require(protocol["intendedUse"] == intended_use, "The approved intended use differs from the expected intended use.")
        if configuration is not None:
            require(protocol["configuration"] == configuration, "The approved configuration differs from the expected configuration.")
        approved=[d for d in site["decisions"] if d["input"]["decision"]=="APPROVE"]
        require(len(approved)==1 and not any(d["input"]["decision"]=="WITHDRAW" for d in site["decisions"]),
                "The sign-off was withdrawn or ambiguous.")
        approval=approved[0];exc=approval["excursion"];qual=exc["qualification"]
        require(exc["site"]==site_name and qual["release"]==release and qual["ownership"]["category"]=="CUSTOMER"
                and exc["serial"]==serial and stock in exc["stock"] and exc["assessorId"] and exc["disposition"] and exc["sourceRef"],
                "The independent excursion does not cover this instrument and stock.")
        require(approval["supplier"]=={"receiptId":supplier["receiptId"],"digest":supplier["digest"]}
                and supplier["digest"]=="sha256:"+hashlib.sha256(archive.read(supplier["entry"])).hexdigest(),
                "The supplier validation attachment differs from the approved release.")
        roles={}
        for record in packet["sources"]:
            data=archive.read(record["entry"])
            require(len(data)==record["sizeBytes"] and hashlib.sha256(data).hexdigest()==record["sha256"],
                    "A reviewed original differs from the dossier.")
            require(record["id"] not in roles, "Duplicate reviewed source identifier.")
            roles[record["id"]]=set(record["roles"])
        for identifier,role in ((exc["stockEvidenceId"],"excursion-stock"),(exc["decisionEvidenceId"],"excursion-disposition"),
                                (exc["authorityEvidenceId"],"excursion-authority"),(approval["input"]["decisionFile"],"signed-approve"),
                                (approval["input"]["authorityFile"],"signatory-authority")):
            require(role in roles.get(identifier,set()),"A required signed source is missing.")
        require(any("excursion-calibration" in group for group in roles.values()),"The calibration evidence is missing.")
        return {"site":site_name,"intendedUse":protocol["intendedUse"],"configuration":protocol.get("configuration"),
                "supplierValidationDigest":supplier["digest"],"release":release,
                "executedTests":verify_executed_tests(site,{r["id"]:r for r in packet["sources"]}),"instrument":serial,
                "lot":stock,"case":exc["caseId"],"disposition":exc["disposition"],"reviewReceipt":exc["receiptId"],
                "temperatureEvidence":verify_temperatures(archive,packet,exc,require_history),"reviewedOriginals":len(roles),"zipSha256":expected}


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive",type=Path)
    parser.add_argument("--require-history",action="store_true",help="Require retained temperature readings or hourly ranges.")
    parser.add_argument("--expected-intended-use",help="Match the approved intended use to your independently held protocol text.")
    parser.add_argument("--expected-configuration",help="Match the approved configuration to your independently held protocol text.")
    for name in ("digest","release","site","serial","stock"):
        parser.add_argument("--"+name,required=True)
    args=parser.parse_args()
    try:
        print(json.dumps(inspect(args.archive,args.digest,args.release,args.site,args.serial,args.stock,args.require_history,args.expected_intended_use,args.expected_configuration),indent=2))
    except (ValueError,OSError,KeyError,TypeError,OverflowError,csv.Error,BadZipFile) as exc:
        sys.exit("Inspection verification failed. "+str(exc))
