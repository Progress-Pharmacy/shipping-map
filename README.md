# State shipping map

Renders Progress Pharmacy's state shipping map and publishes it with GitHub Pages.

**To change a state's status, edit the Excel workbook** "US Shipping Status" in SharePoint
(PRx Operations > Shared Documents > Shipping State Rules), using the Status dropdown in column C.
The map updates within about 15 minutes. Nothing in this repo needs to change by hand.

## How it flows

1. Zapier (`prx-shipping-map-refresh`) notices a Status change in the workbook and saves all
   statuses to `data/statuses.csv` in this repo. A daily Zapier check (`prx-shipping-map-daily-sync`)
   catches anything missed. Each change is a commit, so the history doubles as a change log.
2. The commit runs the GitHub Action, which renders and publishes the files below.
3. Zapier (`prx-onboarding-shipping-label`) reads the same workbook to label new Trello onboarding cards.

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
new category, add it to `CATEGORIES` in `scripts/render.mjs` (and to the Lists tab and the Trello
label workflow).

## Local preview

```
npm ci
npm run render    # uses data/statuses.csv
npm run preview   # uses data/sample.csv
```
