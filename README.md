# State shipping map

Renders Progress Pharmacy's state shipping map and publishes it with GitHub Pages.

**To change a state's status, edit the Excel workbook** "US Shipping Status" in SharePoint
(PRx Operations > Shared Documents > Shipping State Rules), using the Status dropdown in column C.
The map updates within about 15 minutes. Nothing in this repo needs to change by hand.

## How it flows

1. Zapier (`prx-shipping-map-refresh`) notices a Status change in the workbook (it checks every few
   minutes) and saves all statuses to `data/statuses.csv` in this repo. Each change is a commit named
   after the change (for example "Shipping status from SharePoint: Iowa → Not Currently Shipping"),
   so the [commit history](https://github.com/Progress-Pharmacy/shipping-map/commits/main/data/statuses.csv)
   doubles as a change log. Nothing is committed if no status actually changed.
2. The same Zapier workflow then messages Kristine Reyes in Teams (from Ben's account) listing what
   changed, so she can update her Can Not Ship state list.
3. The commit runs the GitHub Action, which renders and publishes the files below.
4. A daily Zapier check (`prx-shipping-map-daily-sync`, 5:45 PM ET) copies the workbook again and
   commits only if something differs, in case a change was missed. It does not message Kristine.
5. Zapier (`prx-onboarding-shipping-label`) reads the same workbook to add a "Ship: …" label and a
   comment to each new card in the Trello Onboarding board's Needs Onboarding list. It never moves cards.

Expect an edit to show everywhere within about 25 minutes: up to ~15 minutes for Zapier to notice,
under a minute to render, and up to 10 minutes of browser caching of the GitHub Pages files.

## Who can edit

Editing the workbook is limited to Ben Sirof and Jessica Finke; everyone else at Progress has view
access. The Zapier workflows connect through Ben's Microsoft 365 account, so it must keep edit access.

## Zapier workflows

| Workflow | Trigger | Does |
|---|---|---|
| [prx-shipping-map-refresh](https://zapier.com/workflow/01a28a06-b5e4-74e4-beb6-1e488681298e) | Status cell changed in the workbook | Commits `data/statuses.csv`, messages Kristine in Teams |
| [prx-shipping-map-daily-sync](https://zapier.com/workflow/01a2c808-33ce-7123-b7ca-4276aa039d82) | Daily, 5:45 PM ET | Commits `data/statuses.csv` only if it differs |
| [prx-onboarding-shipping-label](https://zapier.com/workflow/01a28a19-304e-78b7-9437-b384d8a78bfc) | New card in Trello Onboarding > Needs Onboarding | Adds a "Ship: …" label and comment from the card's Practice State |

Connections used: Microsoft Excel, Microsoft Teams (Ben@ProgressPharmacy.com), GitHub (ben-prx), Trello (prx_bensirof).

## Published files

| File | Use |
|---|---|
| `https://progress-pharmacy.github.io/shipping-map/map.png` | Image for LifeFile (`<img src="…">`) |
| `https://progress-pharmacy.github.io/shipping-map/map.svg` | Same image, vector |
| `https://progress-pharmacy.github.io/shipping-map/` | Interactive page for the website iframe |
| `https://progress-pharmacy.github.io/shipping-map/statuses.json` | The statuses as data |

## Safety check

If any state is missing or has a status the script doesn't recognise, the run fails and
**nothing is published**, so the last good map stays live. The failed run shows in the Actions tab.

Statuses are matched by keyword: "Rxs Now", "Non-sterile", "nuBioAge", "Not Currently". To add a
new category, add it to `CATEGORIES` in `scripts/render.mjs`, to the workbook's Lists tab (the
dropdown source), and to the Trello label workflow (plus a new Trello label).

## History

- Dec 2026: replaced the Datawrapper chart with this repo; source was a Google Sheet read through its public link.
- Dec 30, 2026: source moved to the SharePoint Excel workbook (private to Progress); Zapier commits the
  data here, messages Kristine on changes, and the Trello labels read the workbook. The Google Sheet is no longer used.

## Local preview

```
npm ci
npm run render    # uses data/statuses.csv
npm run preview   # uses data/sample.csv
```
