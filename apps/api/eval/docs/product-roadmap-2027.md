# Fernwood Payments — Product Roadmap 2027

This roadmap lists what the payments product group plans to ship in 2027, quarter by quarter, with an owner for each initiative. Dates are targets, not promises; the roadmap is reviewed at the start of every quarter and changes are announced in the product channel.

## Themes for the year

The year has two themes. The first is getting money to merchants faster: today merchants wait two business days for a payout, and several competitors already pay out on the same day. The second is expanding beyond the eurozone, starting with the Nordic countries and Poland. Every initiative below serves one of these themes.

## Q1: Instant payouts

Merchants will be able to request a payout at any time and receive it within 30 minutes, instead of waiting for the daily batch. Instant payouts carry a fee of 1% of the payout amount, with a minimum of 0.50 EUR. The initiative is owned by Elena Sorensen. A pilot with 20 merchants starts in January, and the target date for general availability is 15 March 2027. The main dependency is the real-time transfer scheme of our banking partner, which has to be certified before the pilot can start.

## Q2: Multi-currency wallets

Merchants will be able to hold balances in more than one currency and choose which currency they are paid out in. At launch the wallets support EUR, GBP, SEK and PLN. The initiative is owned by Marcus Lindahl. The launch depends on our banking partner obtaining an e-money licence in Poland; if the licence is delayed, PLN will launch later than the other three currencies rather than holding back the whole release.

## Q3: Merchant analytics dashboard

The new analytics dashboard replaces the monthly CSV reports that merchants receive by email today. It shows revenue, refunds, chargebacks and payout timing, updated every hour. The dashboard is owned by Aisha Bello. It is built on the event stream that the ledger already publishes, so it needs no new data collection. The CSV reports remain available until 31 December 2027 for merchants who rely on them.

## Q4: Fraud scoring v2

The second version of fraud scoring uses a gradient-boosted model trained on two years of labelled transactions instead of the current hand-written rules. The goal is to cut false declines, legitimate payments we block by mistake, by 30% without increasing fraud losses. The initiative is owned by Tobias Grünwald. Before launch the model runs in shadow mode for six weeks, scoring live traffic without affecting any decision, so that its results can be compared with the rules.

## Dependencies and risks

The biggest risk for the first half of the year is the banking partner: both instant payouts and multi-currency wallets need certifications and licences that we do not control. The fraud model depends on the data science team, which is shared with the risk group and has only three people. If two initiatives compete for them, fraud scoring v2 moves to 2028 rather than shipping without the shadow period.

## Out of scope for 2027

We will not build cryptocurrency payments, physical card terminals or a consumer wallet app in 2027. Requests for these should still be logged in the product feedback board, so that we can size demand for 2028.
