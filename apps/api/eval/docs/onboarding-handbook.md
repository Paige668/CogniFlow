# Engineering Onboarding Handbook — Fernwood Labs

Welcome to Fernwood Labs. This handbook covers the practical parts of your first months as an engineer: getting your equipment, getting access to our systems, how we review code, when you join the on-call rotation, what you can expense and how time off works. It is maintained by the Platform team; if something here is out of date, open a pull request against the handbook repository or tell your onboarding buddy.

## Your first day

Arrive at the Lisbon office at 09:30. Reception will give you a visitor badge for the morning; your permanent badge is printed by lunchtime. Your laptop is waiting for you at the IT desk on floor 3, room 3.14. Every engineer gets a 14-inch MacBook Pro with 32 GB of memory; if you need a Linux workstation instead, ask IT before your start date, because those are built to order and take about two weeks to arrive.

Before you do anything else, run the `fern-setup` script from the IT desk's USB stick. It installs the developer toolchain, enrols the laptop in device management and turns on disk encryption. Do not skip it: a laptop that is not enrolled cannot reach the internal network, and you will not be able to sign in to anything else. The script takes about forty minutes, which is a good moment to have coffee with your onboarding buddy.

## Accounts and access

Your Google Workspace and Slack accounts exist before your first day. Everything else is requested through the access portal, where each request is approved by your manager. GitHub organisation access is usually granted within a few hours. Read-only access to the staging environment comes with GitHub access.

Production access is different. You can request it only after 30 days at the company and after completing the Prod Safety course, and the request must be approved by both your manager and one staff engineer. Production access is reviewed every quarter and removed automatically if you have not used it for 90 days.

## Code review

Every pull request needs two approvals before it can be merged, and at least one of them must come from a code owner of the files you changed. Keep pull requests small: a pull request with more than 400 changed lines should be split, unless most of the lines are generated code or test fixtures. Reviewers are expected to give a first response within one working day. If a review has been waiting longer than that, it is fine to ask in the team channel.

We prefer comments that explain why over comments that only say what to change. Approve with comments when the remaining points are small; request changes only when the pull request should not be merged as it is.

## On-call

New engineers do not go on call straight away. After six weeks you start shadowing: you get the pages, but the primary engineer handles them, and you sit in on the incident calls. Your first shift as primary is after three months, once you have finished at least two shadow weeks.

A rotation lasts one week, and the handover happens on Monday at 11:00 in the on-call channel, where the outgoing engineer lists open issues. Each week as primary on-call earns an allowance of 250 EUR, paid with the following month's salary, whether or not you were paged.

## Expenses

You get a one-time home office budget of 600 EUR for a desk, chair, monitor or anything else that makes working from home comfortable. In addition, each engineer can spend up to 1,000 EUR per calendar year on books, courses and conference tickets without asking for approval; above that, your manager has to agree in advance.

Submit every claim through Payhawk with a photo of the receipt. Claims must be submitted within 60 days of the purchase; older claims are rejected by the finance system and cannot be reopened.

## Time off

Everyone gets 28 days of paid leave per year, on top of Portuguese public holidays. The whole company shuts down between 24 December and 1 January, and those days do not count against your 28. Request leave in the HR portal. For absences longer than three working days, request it at least two weeks in advance so your team can plan around it. Unused leave carries over until 31 March of the following year and is then lost.

## Who to ask

Your onboarding buddy is your first stop for anything in this handbook. For problems with tooling, ask in #platform-help, which the Platform team watches during working hours. For contracts, payroll and leave questions, contact Odile Marchetti in HR.
