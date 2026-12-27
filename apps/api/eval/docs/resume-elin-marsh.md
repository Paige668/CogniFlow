# Elin Marsh

Backend Developer. Payments, Python and Go
elin.marsh@example.com, Gothenburg, Sweden, github.com/example-elin

## Profile

Software engineer (M.Sc. 2021) with an earlier career as a ship's navigator, two backend jobs in payments and logistics, and an interest in developer tooling. Led the move of a nightly batch system to event streams. Looking for a team that owns its services from design to on-call.

## Skills

Languages: Python, Go, TypeScript, SQL, some Rust
Data and infrastructure: PostgreSQL, Kafka, Redis, Terraform, Kubernetes, Google Cloud, GitHub Actions
Practices: code review, incident response, load testing, technical writing, mentoring

## Work experience

Backend Developer, Mar 2023 to Oct 2026
Tidemark Payments, Gothenburg
- Replaced a nightly settlement batch with a Kafka stream, which cut the delay before merchants see a payout from 14 hours to 9 minutes.
- Wrote the load tests that found a connection leak before the 2024 Black Week, and tuned the pool to handle 2,300 requests per second.
- Mentored two junior developers and ran the monthly incident review.

Software Developer, Aug 2021 to Feb 2023
Pinecrate Logistics, Remote
- Built the parcel tracking API in Go with PostgreSQL and Redis, used by 40 warehouse partners.
- Moved 60 cron jobs to Terraform-managed Cloud Run jobs, with alerts for every job that does not finish.

Second Officer, 2012 to 2018
Norrsken Ferries, Stockholm
- Planned routes and stood navigation watch on passenger ferries with up to 1,900 people on board.
- Rewrote the bridge handover checklist, which the company then adopted on all seven ships.

## Projects

Saltmap: open-source tide forecasts, 2025
Rust, WebAssembly, PostgreSQL
- Predicts tides for 310 harbours in the browser, without a server, from public gauge data.
- A check against a year of measurements showed that the error came from air pressure, not from the model, so a pressure correction was added.

Green Grid Challenge (forecasting competition), May 2024
Python, LightGBM, pandas
- Finished 41st of 1,268 teams in forecasting the hourly power demand of 90 cities.
- Found that public holidays caused most of the large errors and added a holiday calendar for each country.

## Education

Lakeshore Institute of Technology, Gothenburg
M.Sc. Computer Science, 2019 to 2021
Thesis: detecting duplicate payments with locality-sensitive hashing.

Harbour Academy, Kalmar
B.Sc. Nautical Science, 2009 to 2012

## Languages

Swedish native, English fluent, German basic
