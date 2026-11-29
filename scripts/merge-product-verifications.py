"""Merge pinned public registry verifications for customer inventory actions."""
import argparse
import json
import re
from pathlib import Path

# These resource names can identify records held in the connected account.
RESOURCES = set("""
account accounts administration agency agent all-inboxes all-users application applications appointment
assessment assistant author automation bases batch-job bill blog-posts board board-ids boards booker bot
brand browser-sessions bucket buckets budget calendar calendars call campaign campaigns channel channels
chat chatbot-uuid chats class-ids client client-email client-group-uuid cohorts collection companies company
compartment contact contacts container-name contracts conversation courses custom-fields custom-object-schemas
customer customers dashboards data-connections data-views databases dataset decision department departments
deployments designs device dns-zones docs document documents dynamic-content-items employee employees
enrollments event events experiments feature-services file file-uploads files folder folders form forms
from-number generations group group-path groups initiative-updates initiatives integrations invoice-requests
job-postings labels lead lead-label-ids list list-ids log macros mailbox mailing-list meeting meetings member
members message my-drives notebook notebooks objects order order-number order-uuid orders org org-name
organization organization-label-ids organization-name owner pages participant phone-number pipelines portal
posts price-rules printer printers product products profile-name proj project project-labels projects
projects-in-prisma-workspace recordings report reservations resource robot saved-cohorts sender shared-drives
sheet site sites spaces spreadsheets supervisory-organization supervisory-organizations supplier surveys table
tables tags task-lists tasks team teams ticket-queue tickets user user-tasks users videos workbook worker
workflow workspace workspace-ids workspaces account-data all-bookings all-lists all-organizations assignable-users
authenticated-user current-user ms365-groups organization-groups organizations profile published-project-metadata
report-groups survey-responses tenant-connections user-details user-info user-information wallet-transactions
""".split())
# Exclude global lookup services whose result could be the same for two customers.
GLOBAL = set("""
ashby_job_postings_api asin_data_api barcode_lookup bol_com domain_group enrich_layer eodhd_apis geoapify
getty_images google_safebrowsing ipgeolocation linkupapi listen_notes mboum news_api open_exchange_rates
product_hunt proxy_spider redcircle_api similarweb_digitalrank_api social_fetch the_odds_api translate_com
""".split())
ALIASES = {'azure_devops_microsoft_entra_id': 'azure_devops', 'help_scout_api_keys': 'help_scout',
           'jira_data_center': 'jira', 'confluence_data_center': 'confluence', 'miro_custom_app': 'miro'}


def merge(base, inputs):
    seen = {(row[0], row[1]) for rows in base['products'].values() for row in rows}
    seen.add(('github', 'list-repositories'))
    products = {}
    for record in inputs:
        if record['revision'] != base['revision']:
            raise ValueError('Mismatched upstream revision')
        for family, rows in record['products'].items():
            for row in rows:
                app, action, version, prop, name, auth, slug, *limits = row
                resource = re.sub(r'^(get|list|find|search|fetch|retrieve)-', '', action)
                resource = re.sub(r'-(id-options|options)$', '', resource)
                if (app, action) in seen or app in GLOBAL or resource not in RESOURCES:
                    continue
                if limits and (len(limits) != 1 or not all(
                    key in {'perPage', 'pageSize', 'limit', 'maxResults'} and type(value) is int and 1 <= value <= 100
                    for key, value in limits[0].items()
                )):
                    raise ValueError(f'Unbounded input for {app}/{action}')
                if (app, action, version) == ('gitlab', 'list-projects', '0.0.3'):
                    # The unfiltered GitLab endpoint can return public projects outside the account.
                    row = [*row[:7], {**(limits[0] if limits else {}), 'membership': True}]
                seen.add((app, action))
                products.setdefault(ALIASES.get(family, family), []).append(row)
    return {'revision': base['revision'], 'sourceDigests': sorted({i['sourceDigest'] for i in inputs}),
            'checkedAt': max(i['checkedAt'] for i in inputs),
            'products': {k: sorted(v, key=lambda r: r[:2]) for k, v in sorted(products.items())}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('inputs', type=Path, nargs='+')
    args = parser.parse_args()
    result = merge(json.loads(args.base.read_text()), [json.loads(p.read_text()) for p in args.inputs])
    args.output.write_text(json.dumps(result, separators=(',', ':'), ensure_ascii=True) + '\n')
