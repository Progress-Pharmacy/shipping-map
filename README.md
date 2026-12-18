# State shipping map

Renders Progress Pharmacy's state shipping map from the shipping status Google Sheet and publishes it with GitHub Pages.

**To change a state's status, edit the sheet** (the dropdown in column C). The map updates within a few minutes. Nothing in this repo needs to change.

## Published files

| File | Use |
|---|---|
| `https://progress-pharmacy.github.io/shipping-map/map.png` | Image for LifeFile (`<img src="…">`) |
| `https://progress-pharmacy.github.io/shipping-map/map.svg` | Same image, vector |
| `https://progress-pharmacy.github.io/shipping-map/` | Page with hover labels and a text list, for the website iframe |
| `https://progress-pharmacy.github.io/shipping-map/statuses.json` | The statuses as data |

## When it runs

- When Zapier reports a change to the sheet (`repository_dispatch`, type `sheet-updated`)
- Every hour as a backup (GitHub pauses scheduled runs in repos with no activity for 60 days; the Zapier trigger is unaffected)
- On any push to `main`, or by hand from the Actions tab ("Run workflow")

## Safety check

If any state is missing from the sheet or has a status the script doesn't recognise, the run fails and **nothing is published**, so the last good map stays live. The failed run shows in the Actions tab with the reason.

Statuses are matched by keyword: "Rxs Now", "Non-sterile", "nuBioAge", "Not Currently". To add a new category, add it to `CATEGORIES` in `scripts/render.mjs`.

## Local preview

```
npm ci
npm run preview   # uses data/sample.csv; output in site/
npm run render    # reads the live sheet
```

The sheet must stay shared as "anyone with the link can view" for the script to read it.
