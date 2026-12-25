# CityTrace v2 — Research Methodology

## Research question

Can public Chicago 311 service-request records be transformed from individual point reports into reproducible approximate location histories that reveal recurring reporting episodes, reports after recorded closure, and candidate spatial outliers?

## Unit of analysis

The source unit is a 311 service-request record. The analytical unit is an **approximate location cluster within one request type**. A cluster is not equivalent to a confirmed physical defect, asset, repair job, or unique incident.

## Data

Source: City of Chicago, 311 Service Requests (`v6vf-nfxy`). The website queries four exact `sr_type` values and uses request IDs, request type, status, origin, created and closed dates, street address, postal code, coordinates, ward, community area, duplicate flag, parent request ID, legacy flag, and owner department.

## Processing sequence

1. Query the selected request types and requested date range.
2. Deduplicate by `sr_number`.
3. Optionally exclude source records flagged as duplicates (default on).
4. Exclude rows without valid creation dates or coordinates and rows outside a broad Chicago coordinate bounding box.
5. Sort the remaining records by creation timestamp and request ID.
6. Group records within request type using the fixed-anchor radius method.
7. Split each location cluster into report episodes using the selected quiet-period threshold.
8. Identify reports created after a prior request in the same cluster had a recorded closure.
9. Calculate the experimental persistence index.
10. Compare each cluster to same-category peers in the same community area or, where too few local peers exist, to same-category citywide peers.

## Fixed-anchor location grouping

Coordinates are projected to local approximate meters using a longitude scale adjusted at Chicago's latitude and a constant latitude scale. Each request is compared with anchors in adjacent spatial-hash cells. The request joins the nearest anchor no farther than the user-selected radius. If no eligible anchor exists, it becomes a new cluster anchor.

Unlike single-linkage connected components, a chain of intermediate records cannot cause the cluster to expand indefinitely: every member is within the selected radius of the fixed anchor. However, the method remains sensitive to the anchor record, chosen radius, geocoding accuracy, and density of nearby distinct objects.

## Reporting episodes

Within a cluster, an episode continues until the difference between consecutive request creation times exceeds the selected gap. An episode is a reporting burst under this definition. It is not an estimate of the true onset or duration of a physical defect.

## Post-closure sequence flag

For each request, CityTrace checks whether an earlier request in the same cluster had a `closed_date` strictly earlier than the later request's `created_date`. The sequence is described as a report after recorded closure. It must not be interpreted as proof that the earlier work was unsuccessful or that the same physical issue returned.

## Experimental persistence index

| Component | Formula | Weight |
|---|---|---:|
| Separated episodes | `min((episodes - 1) / 3, 1) × 100` | 35% |
| Active months | `min(active months / 12, 1) × 100` | 25% |
| Observation span | `min(span days / 365, 1) × 100` | 20% |
| Reports after closure | `post-closure reports / max(1, reports - 1) × 100` | 20% |

The post-closure component is unavailable when there is no valid closure history. Available components are reweighted proportionally. This is a transparent prototype composite. Its weights and scaling thresholds are design choices and have not been empirically validated.

## Candidate outlier signal

The score distribution is constructed from same-category location clusters. If there are at least eight clusters in the same community area, that local peer group is used. Otherwise, same-category citywide peers are used if at least twelve clusters are available. The robust standardized score is `0.67448975 × (cluster score - peer median) / MAD`. If MAD is zero, standard deviation is used as a fallback. CityTrace flags a candidate at 2.5 or above. If peer count or dispersion is inadequate, it suppresses the z-score.

This is a screening signal, not an inferential statistical test. It has no p-value and does not adjust for exposure, reporting opportunity, number of physical assets, street length, land use, population, income, or service delivery context.

## Validation plan

Before describing results as discoveries, an analyst should:

- Inspect a sample of high-persistence clusters on the map and compare their source request addresses and IDs.
- Compare 15 m, 30 m, 40 m, 60 m, and 100 m radius settings.
- Compare 30-, 60-, and 90-day episode gaps.
- Repeat analyses with duplicate-flagged records included and excluded.
- Compare a recent sample with a complete historical extraction.
- Check whether conclusions persist when clusters with missing community-area values are excluded.
- Review source records and, where possible, independently verify physical conditions.
- Compare with published spatial-temporal 311 research and existing municipal analytics tools before making a novelty claim.

## Limitations

311 observations reflect public reporting and municipal recording practices, not complete ground truth. Coordinate precision can be approximate. Repeated reports may be duplicate, nearby, or about different defects. A completed status is administrative and does not independently verify a repair. Anomalies can reflect exposure or reporting differences rather than underlying problem prevalence. Sample truncation changes the population being analyzed. The dataset covers Chicago proper, not every suburb in the greater Chicagoland region.
