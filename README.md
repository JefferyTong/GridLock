# GridLock v2 — Chicago 311 Spatial-Temporal Research Atlas

GridLock is an independent, static research website that analyzes four request types from the City of Chicago's consolidated 311 Service Requests dataset:

- `Pothole in Street Complaint`
- `Street Light Out Complaint`
- `Graffiti Removal Request`
- `Rodent Baiting/Rat Complaint`

It is designed to move beyond plotting individual points. GridLock groups nearby requests into approximate location histories, separates reporting episodes, measures temporal persistence, flags reports created after earlier recorded closures, and identifies candidate outlier locations relative to same-category peers.

**GridLock is not an official City of Chicago service. A cluster is not a verified physical asset or defect, and an analytical signal is not evidence of municipal fault.**

## What's new in v2

1. **Fixed-anchor spatial grouping.** Reports are assigned to a cluster only when they are within the selected radius of that cluster's first-record anchor. This avoids single-linkage chaining, where a long chain of nearby points can join distant ends into one cluster. It remains an approximate coordinate grouping and can still combine separate assets within the radius.
2. **Reporting episodes.** Within a cluster, consecutive reports belong to the same episode until the gap from the previous report exceeds the selected threshold. Two or more episodes mean separated reporting bursts, not proof that one defect remained unresolved.
3. **Experimental persistence index.** A transparent 0–100 composite combines separated episodes (35%), active months (25%), observation span (20%), and reports after recorded closure (20%). If there are no usable closure records, that component is omitted and remaining weights are rescaled. The index is a prototype metric, not an empirically validated scale or probability.
4. **Post-closure sequence flags.** A request is flagged when an earlier request in the same approximate cluster has a closed date strictly before the later request's creation date. The later report may be about a new or nearby issue; it does not establish failed repair.
5. **Peer-relative outlier signals.** Each cluster's persistence index is compared with same-category clusters in the same community area when at least eight peers exist. Otherwise the analysis uses same-category citywide peers when at least twelve clusters exist. A robust standardized score of 2.5 or higher is labeled a candidate outlier. It is not a formal significance test, p-value, causal finding, or risk-adjusted comparison.
6. **Reproducible tests and exports.** The analysis engine is separated into `analysis.js`; `tests/analysis.test.mjs` tests core logic; cluster and cleaned-record CSV exports are included.

## Names used on the website

The website uses plain-language names for the terms in this README and in `METHODOLOGY.md`. The calculations are the same.

| On the website | In the documentation |
|---|---|
| Spot | Approximate location cluster |
| Wave | Reporting episode |
| Repeat score | Experimental persistence index |
| Stands out | Candidate outlier |
| Reports after an earlier one closed | Post-closure sequence flag |

## Map background

The map uses CARTO's Voyager tiles, which need a free key from https://carto.com/basemaps/apikey. The key is set in `CARTO_BASEMAP_KEY` near the top of `app.js`. If CARTO's tiles fail to load, the map switches to OpenStreetMap tiles.

## Publish with GitHub Pages

The website is plain HTML, CSS, and browser JavaScript. It has no build step and needs no backend to publish.

1. Create a GitHub repository, for example `gridlock`.
2. Upload the **contents** of this folder into the repository root. `index.html`, `app.js`, `analysis.js`, and `styles.css` must be at the top level. Include `.github/workflows/deploy.yml`.
3. In the repository, open **Settings → Pages**.
4. Under **Build and deployment → Source**, select **GitHub Actions**.
5. Push to the `main` branch. The included workflow runs the analysis tests and deploys the static site if they pass.
6. After the workflow completes, the site should be available at `https://YOUR-USERNAME.github.io/gridlock/` for a repository named `gridlock`.

For GitHub Free, GitHub Pages generally requires a public repository. The published site itself is public.

## Run locally for development (optional)

A local server is only needed for local development because browser ES modules are commonly blocked from `file://` pages. From this folder run:

```bash
python -m http.server 8000
```

Then visit `http://localhost:8000`.

## Run the analysis tests

Requires Node.js 20 or later. There are no third-party npm dependencies for the tests.

```bash
npm test
```

The tests cover duplicate filtering, fixed-anchor cluster behavior, episode segmentation, post-closure sequence logic, and peer-relative outlier scoring.

## Data source and fields

Primary source: [Chicago 311 Service Requests](https://data.cityofchicago.org/Service-Requests/311-Service-Requests/v6vf-nfxy)

Socrata endpoint: `https://data.cityofchicago.org/resource/v6vf-nfxy.json`

The current website queries the following source fields: `sr_number`, `sr_type`, `status`, `origin`, `created_date`, `closed_date`, `street_address`, `zip_code`, `latitude`, `longitude`, `ward`, `community_area`, `duplicate`, `parent_sr_number`, `legacy_record`, and `owner_department`.

The dataset includes requests created after the new 311 system launched on December 18, 2018, plus some legacy records. The City's metadata says the dataset is updated multiple times per day. GridLock's date window defaults to 2021 onward; users can change it.

The four request type strings above are exact values in the source dataset's `sr_type` field. The `duplicate` flag and `parent_sr_number` field are included in the source schema. By default, duplicate-flagged records are excluded, but users can toggle that setting and reload.

## Analysis details and interpretation

### Spatial clusters

The interface uses a configurable 15–100 meter radius. A record is assigned to the nearest eligible fixed anchor within the radius. Every assigned record is therefore within the chosen radius of the anchor, preventing connected-component chaining. The method is deterministic for a fixed sorted input, but which request becomes the anchor depends on the records included in the selected date window and sample.

This method does not determine whether two reports refer to the same pothole, lamp, wall, or rodent site. Dense streets may have distinct physical issues within the same radius. The radius should be varied in sensitivity checks.

### Reporting episodes

Reports are sorted by creation date within each cluster. A new episode begins when the gap from the previous report is greater than the selected threshold (default 60 days). This threshold is a research setting, not an official City definition. Results should be checked at multiple gap settings (for example 30, 60, and 90 days) before drawing conclusions.

### Persistence index

The index is calculated from four components:

- Separated episodes: `min((episode_count - 1) / 3, 1) × 100`, weight 0.35.
- Active months: `min(active_months / 12, 1) × 100`, weight 0.25.
- Observation span: `min(span_days / 365, 1) × 100`, weight 0.20.
- Post-closure reports: `post_closure_reports / max(1, reports - 1) × 100`, weight 0.20, when at least one valid closure is present.

The weighted mean is normalized over the components available for that cluster. This score was designed to make the assumptions inspectable; it has not been calibrated against field inspections or validated against a ground-truth dataset.

### Candidate outliers

The current prototype uses a robust standardized score based on the median and median absolute deviation (MAD). It compares the same request type within the same community area where at least eight clusters are available; if not, it falls back to same-category citywide clusters when at least twelve are available. A 2.5 threshold is only a screening rule for further review. It does not correct for street length, asset counts, population, complaint propensity, exposure time, maintenance schedules, or other confounders. When dispersion is zero or peer counts are too small, the website suppresses the score rather than manufacturing an outlier label.

### Reports after recorded closure

A later request is flagged only if at least one earlier request in the cluster has a `closed_date` strictly before the later request's `created_date`. City data documentation explains that, for potholes, a request may be marked completed after inspection when no pothole is found or when it has already been filled; a single request can also lead to repairs of multiple potholes on a block. Thus, a subsequent report could be a new or nearby issue.

### Sampling and browser constraints

The record cap is applied independently to each selected request type. When a cap is reached, the website warns that results are truncated to the newest records in the selected date window. A recency-biased sample can omit older events and change cluster anchors, episode counts, and anomaly comparisons. For serious research, use the CSV export to reproduce the analysis on complete, versioned extracts and compare samples with full pulls.

The analysis runs in each visitor's browser. GitHub Pages hosts the code, not the data. The public API can rate-limit requests, and browser performance depends on record volume and device capabilities. The interface loads one query per selected category and does not persist records to a hosted database.

### Geographic scope

This source is for the City of Chicago. It does not cover all Chicagoland suburbs such as Naperville, Evanston, or Aurora.

## Research context

The City's point map already supports viewing and filtering individual service requests. GridLock's intended contribution is the additional spatial-temporal analysis layer: fixed-anchor location grouping, gap-defined reporting episodes, a transparent experimental persistence measure, post-closure sequence flags, and peer-relative screening. This is a research prototype; its novelty and utility should be evaluated against related municipal analytics and academic literature before making a claim that the method has never been used before.

The Chicago Office of Inspector General published an audit of the 311 service request process on February 26, 2026. It discusses public understanding of request status and the City's ability to use 311 data proactively. That audit motivates careful analysis but does not validate GridLock's own metrics.

## License and third-party resources

- Project code: see `LICENSE.txt`.
- Chicago 311 data: subject to the City of Chicago Data Portal's terms.
- Map library: Leaflet, loaded from unpkg CDN.
- Map tiles: CARTO, with OpenStreetMap attribution. OpenStreetMap tiles are the backup.
- Fonts: Google Fonts.
