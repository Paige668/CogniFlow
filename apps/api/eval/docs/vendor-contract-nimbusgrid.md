# Contract Summary: Cloud Hosting with Nimbusgrid

This is an internal summary of the hosting contract between Fernwood Labs and Nimbusgrid GmbH, written by Procurement for engineering and finance. It is not a substitute for the signed contract, which is stored in the legal document system. Where this summary and the contract differ, the contract wins.

## Parties and term

The contract was signed on 3 March 2026 by Fernwood Labs and Nimbusgrid GmbH. The initial term is 36 months. After that it renews automatically for periods of 12 months unless either party gives notice (see Termination). The contract covers compute, managed PostgreSQL, object storage and network egress in Nimbusgrid's European regions.

## Pricing

Fernwood Labs commits to spending 180,000 EUR per year. In return we get a 22% discount on the list price for compute and managed databases. Object storage and network egress are billed at list price. If we spend more than the commitment, the overage is billed at list price minus 10%. If we spend less, we still pay the full commitment; unused spend does not carry over to the next year.

Invoices are issued monthly and are payable within 30 days. Prices are fixed for the initial term; at renewal Nimbusgrid may raise list prices by at most 5% per year.

## Service levels

Nimbusgrid guarantees 99.95% monthly uptime for compute and managed databases. If uptime in a month falls below 99.95%, we are entitled to a credit of 10% of that month's fee for the affected service; below 99.0%, the credit is 25%. Credits are not paid automatically: we must claim them within 30 days of the end of the month in which the downtime happened. Planned maintenance announced at least five days in advance does not count as downtime.

## Support

We are on the Enterprise support tier. Priority 1 incidents (production down) get a first response within 15 minutes, 24 hours a day, every day of the year. Priority 2 incidents get a response within two hours during business hours. Our named technical account manager at Nimbusgrid is Hendrik Aalto, who also runs a quarterly review of our usage and costs.

## Data protection

All customer data must stay in Nimbusgrid's Frankfurt and Amsterdam regions; the contract forbids replication outside the European Union. Nimbusgrid may use the subprocessors listed in the contract's annex and must tell us 30 days before adding a new one, so that we can object. In case of a personal data breach, Nimbusgrid must notify us within 48 hours of becoming aware of it.

## Termination

Either party can end the contract at the end of a term by giving 90 days' written notice before the renewal date. Either party can also terminate for cause if the other side breaches the contract and does not fix the breach within 30 days of being told about it. After termination, Nimbusgrid keeps our data available for export for 60 days and provides reasonable help with the export at no extra cost.

## Internal owner

The contract owner at Fernwood Labs is Agnes Whitfield, procurement lead. Engineering questions about quotas and architecture go to the Platform team. Because the initial term ends in March 2029, the decision whether to renew has to be taken before the 90-day notice deadline in early December 2028; Agnes will schedule the renewal review for September 2028.
