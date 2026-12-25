# GridLock
GridLock is a site that shows where Chicago residents continuously report the same kind of issues. Referencing this City of Chicago Office of the Inspector General [report]([url](https://igchicago.org/2026/02/26/oig-finds-lack-of-clarity-transparency-in-the-311-request-process/)), I took issues from the audit of the 311 service to "fill in the gaps" and reveal recurring problems, which aren't displayed in the typical methods that track 311 requests.

GridLock covers potholes, faulty streetlights, graffiti, and rodent reports. Instead of following one request at a time, GridLock examines the location: how often people have reported a spot, over how long of a duration, and whether reports reappear after an earlier one was closed. 

- The audit found that 311's website and app don't always provide enough detail to understand why a request was closed. Although GridLock can't supply a direct reason, it can show whether more reports came in nearby afterward, evidencing an incomplete or impermanent request.
- The audit also found that 311 doesn't give people clear information about work timeframes. GridLock shows the median time to close based on the City's reported dates.
- GridLock helps examine patterns that emerge across the city. Limited staffing holds back the 311 line's ability to use complaint data to proactively improve services, but GridLock clarifies repeat locations so anyone can explore them. 

GridLock takes in thousands of 311 reports, then examines places where requests are concentrated. This is done through a few major steps:
- First, it gathers the reports. When you choose "Show the reports," your browser asks the City's public database for the newest reports of each kind, up to 10,000 per kind. Note: for greater report numbers, the site does take much longer to load.
- Then, it removes reports with no usable date or location, repeated entries, and reports the City marked as duplicates.
- Then, reports are grouped into spots. The first report "marks" a spot, and later reports of the same variety within a set radius joins that spot.
- New "waves" are each spot's history split into durations. If a spot goes quiet for more than a certain duration (defaulted to 60 days) and is then reported again, that starts a new "wave." This way, viewers can differentiate between issues that had unrelated recurrences and issues that relapsed quickly due to poor fixes or were just marked "completed" without verification.
- Next, GridLock checks what happens after the report is closed. It counts reports made after an earlier one at the same location was closed. Locations are given a score from 0 to 100. This score combines the number of waves (35%), active months (25%), length of history (20%), and reports after closing (20%). Locations are displayed with their size proportional to their weighted score. Then, spots that stand out relative to others of the same kind in the community area are flagged. These are outlined with a dark border.
