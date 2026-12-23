# Lead Desk incident log

Run `npm test` with Node 22.13 or later. For the original failures, run the tests at commit `d53191f` with `TZ=UTC`. That revision contains the regression cases before the fixes. The four original tests pass there. Node 24 treated the original directory argument as a module, so the test script now selects the test files explicitly.

## 1. Missing leads in the morning summary

I placed four leads one millisecond either side of the two midnights around January 1 IST. On a UTC host the first lead of the day disappeared. The January 1 start string had no offset, so JavaScript interpreted it as midnight on the host. The end already specified +05:30. That mismatch dropped 00:00 through 05:29 IST, including enquiries made just after midnight. The 23:59:59.999 IST case already passed. I couldn't reproduce a loss specifically before midnight.

The digest now uses two consecutive IST midnights. January 1 starts at December 31 18:30 UTC and ends just before January 1 18:30 UTC. The next digest owns that exact boundary. The test checks the IDs on both sides of the year change.

## 2. Leads today resets on the live site

I inserted a lead directly into SQLite and asked an instance that had handled no submissions for its count. It returned zero. Each Lambda copy had a separate JavaScript counter. Even a warm copy could keep yesterday's count until the next write.

The stats route counts persisted rows within today's IST window. Migration 005 indexes the timestamp. The insert and the read use the same clock. The test advances the clock across midnight without posting another lead and checks that the count goes from one to zero.

## 3. Slow list

I counted prepared statements for 401 leads with one owner. The old route prepared 404 statements, including the user lookup, list, 401 note counts and one owner lookup. At the documented 10 ms per round trip, that's roughly four seconds of network time alone.

The list now joins owners and notes in a single query grouped by lead ID. Left joins keep unassigned leads and COUNT(notes.id) returns zero for an empty join. Migration 005 indexes notes by lead and time. The same fixture now takes two statements including authentication. The test also checks names, counts and newest-first ordering.

## 4. Cross-team access

A sales manager got both rows from a two-team fixture. Managers shared the admin branch in leadScope. Opening a known ID or posting a note skipped the scope entirely.

Managers now get a team predicate. The list, detail and note routes all enforce the same rules. An inaccessible ID returns 404, and the test verifies that no note was written. Admins retain full access. Members can see their own and unassigned leads within their team.

The dashboard's summary response also exposed the full lead array. Only date and count go back to the browser now. The scheduled message still includes the details. The demo's user picker and trusted x-user-id header remain in place. A real deployment would need authenticated identities and a protected scheduler endpoint.

## 5. Blank notes

I ran 001 and 002, inserted two notes, then applied 003. The new content column started out NULL for every row. The update selected only non-NULL values, so it copied nothing. The text survived in body.

Migration 004 copies body only where content is NULL. The upgrade test checks an old note, a later edit, the original lead reference and a second migration run. The seed script now fills both fields because it runs after migrations. Existing installations can run `npm run migrate` without reseeding.

## 6. Duplicate enquiries and thank-you messages

Two overlapping requests with the form's UUID both sent mail before inserting. The database accepted the same submission_id twice. The test sends the pair in parallel and retries once more. All three responses now identify one row, with one message in the local outbox.

Migration 006 keeps the oldest ID mapping for each repeated key and clears the key on later copies. Historical leads and notes stay intact for manual review. A unique index arbitrates concurrent inserts across instances. Only the successful insert sends mail and returns 201. A replay gets 200 with the original ID. Separate keys and legacy requests without keys remain independent. The form disables Send while waiting.

This prevents duplicate sends for the same key. If the provider fails after insertion, a retry will find the saved lead and skip mail. Guaranteed delivery would need a durable mail queue and provider-side deduplication.
