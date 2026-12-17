# Use cases

Status: implemented for the final delivery, 9 December 2026. The use cases were proposed on 2 October 2026, reconciled on 3 October 2026, amended on 18 October 2026 after the interviews of October 2026 (source code INT in the requirements) and amended on 9 December 2026 to match the code. The phone steps were checked on the authors' own phones on 14 December 2026 and passed. The use cases follow the
diagram [use-cases.svg](../diagrams/use-cases.svg) (Figure 2) and keep its names; the
diagram shows the names without IDs, and the IDs (such as UC1b, UC1c, UC5b and UC9b) are given in this document. UC23 and UC24 describe the study codes for posters (decision D6). UC25 to UC27 describe the optional participant account (decision D7), and the check against joining a study twice is part of UC1, UC1b and UC1c. The study questions (FR-109) are a step of UC1, the response scale is defined in UC9, and the timeline and the adherence matrix of a participant belong to UC11. UC28 to UC33 were added on 9 December 2026: sending an activity now (UC28), the field notebook (UC29), activity templates (UC30), recording a route (UC31), drawing an entry (UC32) and the study overview (UC33). UC34 to UC36 were added on 15 December 2026 for the team field diary: pairing a phone (UC34), writing a note or recording a conversation (UC35) and reading and editing in the portal (UC36). The diagram has not been redrawn for them and shows UC1 to UC27 only. Requirement IDs refer to [requirements](requirements.md).

## Actors

| Actor | Role |
|---|---|
| Participant | Joins one or more studies on one phone, receives activities and records entries in the mobile app. Has no account unless the person creates one (UC25), only an alias and a device token for each study. May also be a member of the volunteer pool (UC18), which has no study and no alias |
| Researcher | Creates and runs studies in the dashboard, and recruits from the volunteer pool by criteria without seeing any pool member. Owner or collaborator of each study (`study_member`) |
| Administrator | Manages researcher accounts, oversees all studies, reads the audit log and handles erasure requests that reach the team, sees the erasures scheduled from the app and the counts of the volunteer pool. Signs in with a TOTP code |
| Mail server | External to the app, internal to the platform. The platform's own mail server sends the 6-digit codes of the email method (UC25, UC26). In the course project it is a local mail catcher on the lab network that keeps the mail and delivers none |
| Google sign-in | External system, a production option that is off in the course project. Signs a person in to the account with a token that the API verifies (UC25, UC26) |
| Push notification service | External system (Expo Push, with FCM underneath) that delivers notifications to phones. Best effort |
| Scheduler | Internal system actor. Plans prompts and sends them. Two replicas, one active |
| System (erasure job) | Internal system actor that runs the permanent erasure 7 days after a participant asked for it in the app, and marks pool invitations as expired and declines the entries by study code that nobody decided. Appears as the actor `system` in the audit log. It is not drawn in the use case diagram. It is the API role that has access to identities and files, not the scheduler |

## Relationships in the diagram

| Relationship | Meaning |
|---|---|
| UC1 includes UC2 | Joining a study always ends with accepting the informed consent |
| UC1b and UC1c include UC2 | Scanning a QR code (UC1b) and joining from a pool invitation (UC1c) are two more ways to reach the same invitation card and the same consent as UC1. The pool invitation needs a pool membership (UC18) and is sent by UC19 |
| UC23 and UC24 with UC1 | A study code made in UC23 is typed or scanned in UC1 (UC1b reads it from a QR code) by many people. When the code requires approval, each entry waits in `pending_approval` until a researcher decides it in UC24 |
| UC25 extends UC1 | Extension point: the study code requires an account (FR-95, UC1 3e). Only then does UC1 hand the person to UC25 (or UC26) and back to the invitation card. UC25 is a goal of its own, started from the settings with no study involved, so the Participant is also associated with it directly |
| UC25 and UC26 use the mail server | The email method sends a 6-digit code. The Google method uses the Google sign-in system when the deployment turns it on |
| UC26 and UC27 | UC26 brings the participations of an account back on a new phone. UC27 deletes the account, with an option that starts the erasure of UC20 for every linked participation |
| UC5b extends UC5 | Location is attached only when the activity asks for it (extension point: step 3 of UC5). The date and time are not part of UC5b, because UC5 always stores them |
| UC28 extends UC9 | The "Enviar agora" action is in the activity editor. The scheduler places the requests (UC9b rules), and the participant receives them as in UC4 |
| UC30 and UC9 | An activity is saved as a template in UC30 and a new activity is created from a template in UC9 |
| UC31 extends UC5 and UC5b | The route is recorded during the recording, for an activity that asks for it. The position is foreground only |
| UC32 is a way of UC5 | A drawing is one of the entry types of UC5 |
| UC33 and UC11 | The overview is the first page of a study. UC11 follows the adherence and the entries in more detail |
| UC34, UC35 and UC36 | A study of kind `team` has no participants. The phone is paired in UC34, the notes are written on the phone in UC35 and read and edited in the portal in UC36. Unlike UC29, the notes belong to the team, not to one researcher |
| UC9b and the scheduler | The scheduler is the primary actor of UC9b. The nightly run is started by the scheduler, not by UC9, so UC9 does not include UC9b. The rules saved in UC9 are only read by the next nightly plan |
| UC4 and UC9b use the push notification service | Notifications are delivered through it |
| UC19 uses the push notification service | The pool invitation notification is delivered through it |

## Summary

| ID | Name | Primary actor |
|---|---|---|
| UC1 | Join a study with an invite code (personal or study code) | Participant |
| UC1b | Join a study by scanning a QR code | Participant |
| UC1c | Join a study from a volunteer pool invitation | Participant |
| UC2 | Accept informed consent | Participant |
| UC3 | Declare daily availability | Participant |
| UC4 | Receive an activity | Participant |
| UC5 | Record an entry (text, photo, video, audio, scale, choice, drawing) | Participant |
| UC5b | Attach location | Participant |
| UC6 | Send entries recorded offline | Participant |
| UC7 | Review own entries | Participant |
| UC8 | Create and configure a study | Researcher |
| UC9 | Define activities and schedule rules | Researcher |
| UC9b | Plan prompts (constraint scheduler) | Scheduler |
| UC10 | Invite participants | Researcher |
| UC11 | Follow adherence and entries in real time | Researcher |
| UC12 | Tag and filter entries | Researcher |
| UC13 | Export data (CSV; location and media optional) | Researcher |
| UC14 | Manage researcher accounts | Administrator |
| UC15 | Oversee all studies | Administrator |
| UC16 | Consult the audit log | Administrator |
| UC17 | Handle data erasure requests | Administrator |
| UC18 | Join the volunteer pool | Participant |
| UC19 | Recruit participants from the volunteer pool | Researcher |
| UC20 | Erase own data in the app | Participant |
| UC21 | Switch between studies on one phone | Participant |
| UC22 | Leave a study and keep the data | Participant |
| UC23 | Create and manage a study code | Researcher |
| UC24 | Approve or decline entries | Researcher |
| UC25 | Create a participant account (optional) | Participant |
| UC26 | Restore the participations on a new phone | Participant |
| UC27 | Delete the account | Participant |
| UC28 | Send an activity now | Researcher |
| UC29 | Keep a field note | Researcher |
| UC30 | Reuse an activity as a template | Researcher |
| UC31 | Record a route | Participant |
| UC32 | Draw an entry | Participant |
| UC33 | Review the study overview | Researcher |
| UC34 | Pair a phone with a team study | Researcher |
| UC35 | Write a field note or record a conversation | Researcher |
| UC36 | Read and edit the team diary in the portal | Researcher |

## Participant use cases

### UC1 Join a study with an invite code (personal or study code)

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | Become a participant of one study on this phone |
| Preconditions | Either the researcher has created the participant and given the participant a personal invite code that is unused and issued less than 7 days ago, or the participant has a study code (UC23) that is on, before its end date and, when it has an entry limit, below it. The app is installed and has a connection |
| Trigger | The participant opens the app, chooses to join and chooses to type the code. UC1b scans the code instead, and UC1c starts from a pool invitation |
| Related requirements | FR-01, FR-02, FR-03, FR-72, FR-90, FR-92, FR-93, FR-95, FR-104, FR-105, FR-106, FR-109, NFR-39, NFR-46, NFR-57, NFR-71, NFR-72, NFR-81 |

Main success scenario:

1. The participant types the invite code: 12 characters for a personal code, 8 for a study code. The app is in Portuguese only and offers no choice of language (decision D8).
2. The app sends the code to the API, with the Android ID of the installation (FR-105) and, when the phone is signed in to an account, the account token.
3. For a personal code, the API checks the hash of the code, that it is unused and not expired, and that the per-IP attempt limit is not exceeded. It does not consume the code. A study code is reusable and stored readable, so it is checked differently (extension 3c; FR-88, NFR-71). The API also checks, with the device hash of the study and with the account, whether this person already has a participation in the study (extension 3f), and discards the Android ID.
4. The API returns what the invitation card needs: the study title, the team, the dates, the requests per day, the expected effort, what is recorded and whether location is requested.
5. The app shows the invitation card with three choices: accept, decline and decide later.
6. The participant accepts. The API creates a random 256-bit device token, stores its SHA-256 hash with the participant row, stores the device hash of the phone (FR-105) and, when the phone is signed in, the link to the account (FR-104), and invalidates the invite code.
7. The app stores the token in the phone's secure storage.
8. The system runs UC2 (include).
9. When the study defines questions, the app shows them (FR-109), with a note that the answers are linked to the participant's pseudonym and not to a name. The participant answers them or leaves them unanswered.
10. The app shows the participant's study and asks for the availability (UC3).

Extensions:

- 3a. The code is wrong, used or expired: the app shows a card that says so (3h) and invites the participant to ask the researcher for a new code.
- 3b. The attempt limit is reached: the API answers `429` and refuses further attempts from that address for a period.
- 3h. The app shows the outcome of the lookup on its own card: an expired code, a code already used, a code of a closed study, too many attempts (`429`), waiting for approval, declined, and already a participant of the study (3f). Each card says what the person can do next.
- 5a. The participant declines: no token is issued, the code stays valid until it expires and the app returns to the welcome screen.
- 5b. The participant decides later: no token is issued, the code stays valid until it expires and the app keeps the invitation so that the participant can return to it.
- 8a. The participant declines the consent: the joining is not completed and no prompt is planned for the participant.
- 2a. There is no connection: the app asks the participant to try again; joining needs the network.
- 3c. The code is a study code. The API checks that it is on, that its end date has not passed and, when a limit is set, that its entries are below it, and the per-IP limit counts the lookup as for a personal code. The card carries the line "entry by the poster of this study" and, when approval is on, says that the team confirms each entry.
- 3d. The study code is off, replaced, past its end date or at its limit: the API answers with the same generic error as for a wrong code.
- 6b. The code is a study code: the code is not consumed, because many people use it. The API creates a new participant row for this person with a new device token, counts one entry in the same statement that checks the end date and the limit, when one is set, and, when approval is off, gives a new alias. Each person is a separate pseudonym.
- 3e. The study code requires an account (FR-95) and the phone is not signed in to one: the card is shown with a plain notice that an account is needed, and the API refuses the acceptance until the phone is signed in. The participant creates an account (UC25) or signs in (UC26) and returns to the card. The code is not consumed.
- 3f. The device hash or the account matches a participant row of this study (FR-106): the API creates no new row, does not consume the code and answers by the state of that row.
  - Active: "Already takes part in this study", with "Open the study". The card is not shown, and the app says that the code was not used.
  - Withdrawn (UC22): "You left this study on <date>. Come back?", with "Come back to the study" and "Not now". Coming back returns the person to the same pseudonym and the data already sent, issues a new device token that replaces the earlier one, and requests restart from the next nightly plan. "Not now" changes nothing.
  - Erasure scheduled (UC20): "The data of this study will be erased on <date>", with "Cancel the erasure".
  - Waiting for approval: the waiting screen of 8b. Declined: the entry was not accepted, and no new entry is created while the declined row exists, which is until the system deletes it 7 days after the decision (proposed here).
  - Erased: no participant row and no device hash remain, so nothing matches and the person joins as a new participant, with a new alias.
  - The phone does not hold the valid token of the matched row, for example after a reinstall: when the person confirms, the API issues a new token for that row and revokes the earlier one.
- 3g. A person with another phone, or after a factory reset, and with no account: the check finds nothing, because the Android ID is different, and the person can enter a second time. Approval of the entry (8b) and the account requirement (3e) cover this case, and it is a declared limitation.
- 8b. The study code requires approval (the default): the consent, the answers to the study questions, the hours (UC3) and the notification choice are stored as usual, the participant has the status `pending_approval` and no alias, and the app shows a waiting screen that says the team will confirm the entry, that the person will be told and that no request is sent until then. No prompt is planned. UC24 decides the entry. When the team approves, the app is told (a notification that names no study, and the app also asks when it opens), the participant becomes `active` with an alias and requests start from the next nightly plan. When the team declines, the app tells the person plainly that the entry was not accepted.
- 9a. The participant leaves a question unanswered, or all of them: nothing is stored for those questions and the participant continues. A study that defines no questions skips step 9.

Postconditions: The phone holds a device token linked to one `participant` row that holds the device hash of the phone and, when the phone is signed in, a link to the account, the personal invite code can no longer be used and the consent is recorded. A study code stays usable by others, and with approval the row is `pending_approval` until UC24. After 5a or 5b the code is still unused.

### UC1b Join a study by scanning a QR code

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | Reach the invitation card of a study without typing the code |
| Preconditions | As for UC1. The researcher shows the invite code as a QR code on the dashboard or prints it |
| Trigger | The participant chooses "scan the QR code" on the welcome screen |
| Related requirements | FR-71, FR-72, FR-01, FR-02, FR-03, FR-105, FR-106, NFR-39, NFR-46 |

Main success scenario:

1. The app asks for permission to use the camera and opens the scanner.
2. The participant points the phone at the QR code, for example on a poster, and the app reads the invite code (12 characters for a personal code, 8 for a study code). The app stores no image.
3. The flow continues as UC1 from step 2: the same checks and attempt limit, the same check for a participation already held (UC1, 3f), the invitation card, the choice, the token and UC2.

Extensions:

- 1a. The participant refuses the camera permission: the app offers to type the code (UC1).
- 2a. The image holds no readable invite code: the app says so and keeps scanning.

Postconditions: As for UC1.

### UC1c Join a study from a volunteer pool invitation

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | Join a study that recruits people like the participant, with no code |
| Preconditions | The participant is a pool member with invitations active (UC18). A researcher sent an invitation to the member (UC19) less than 7 days ago |
| Trigger | The push notification of the invitation arrives and the participant opens it |
| Related requirements | FR-77, FR-78, FR-72, FR-03, FR-02, FR-105, FR-106, NFR-52, NFR-69 |

Main success scenario:

1. The phone shows a notification that says only that there is a new study in which the participant can take part.
2. The participant opens it. The app asks the API for the invitation with the pool credential.
3. The app shows the invitation card of UC1, with a line that says why the participant was invited (member of the pool, living in the concelho given) and the date on which the invitation expires.
4. The participant accepts. The API creates a new participant row in the study with a new alias and a new device token, marks the invitation `accepted` and does not copy the pool profile.
5. The app stores the token in the phone's secure storage.
6. The system runs UC2 (include), the app shows the study questions when the study defines any (UC1, step 9) and asks for the availability (UC3).

Extensions:

- 4a. The participant declines: the invitation becomes `declined` and no participant row is created.
- 4b. The participant decides later: the invitation stays `sent` until it expires, and then becomes `expired`.
- 2a. The invitation has expired: the app says so and the participant cannot accept it.
- 1a. The notification is not delivered: the push service is best effort. When the app is opened it asks the API for pending invitations (proposed here, as for prompts in UC4).
- 6a. The participant declines the consent: the joining is not completed and no prompt is planned. The invitation stays `accepted`.
- 4c. The phone or the account already has a participation in this study: as UC1, 3f. The invitation is not used up and the person is taken to the state of the existing participation. A person who returned by this route to a participation that was erased joins as new.

Postconditions: The study has a new participant row under a new alias. The invitation record names the study and the pool member and does not name the participant row. The pool profile is unchanged and was not copied.

### UC2 Accept informed consent

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | Give informed consent before the first activity |
| Preconditions | The participant has accepted the invitation card of a study, by code, QR code or pool invitation, and has not yet accepted the current consent version |
| Trigger | UC1, UC1b or UC1c reaches the consent step |
| Related requirements | FR-03, FR-126, FR-80, NFR-44 |

Main success scenario:

1. The app shows the consent text in Portuguese.
2. The text states the purpose of the study, what is collected, that the participant can leave the study or erase their data in the app, that an erasure started in the app leaves no copy in the backups on the erasure date and that an erasure that reaches the team clears the backups within 7 days, and what not to record (people who have not agreed to take part, documents, house numbers).
3. The participant accepts.
4. The API stores the accepted version label, the wording accepted and the time in `consent`.

Extensions:

- 3a. The participant declines: no `consent` row is stored and no prompts are sent.
- 4a. The API is unreachable: the acceptance stays on the phone and is sent when the connection returns; prompts are not delivered before the row exists.
- 4b. The consent text of the study changed since the person read it: the API answers `409 consent_version_changed` and the app asks the participant to read the text again.
- 5a. Later, from the study screen, the participant opens the accepted text and the date of acceptance, also with no connection.

Postconditions: `consent` holds the version, the wording and the time for the participant.

### UC3 Declare daily availability

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | Tell the platform when requests may arrive |
| Preconditions | The participant has joined a study |
| Trigger | The participant opens the availability screen, or the app asks for it after joining. The same component is used in both places |
| Related requirements | FR-05, FR-46, FR-53, FR-84 |

Main success scenario:

1. The participant adds one or more intervals, each with a start time, an end time and the weekdays on which it applies, or chooses "any time".
2. The app sends the intervals, or the "any time" choice, to the API.
3. The API stores each interval as a row of `availability` and the choice of "any time" in `participant.availability_any_time`.
4. For each plan date the scheduler takes the union of the intervals whose weekdays include that date, or the whole activity window for "any time", as the availability of the participant, and uses it for the domains in the next nightly plan.

Extensions:

- 3a. The participant changes the intervals during the day: the API stores them and the scheduler replans only that participant's remaining prompts of the day (UC9b), keeping sent prompts fixed.
- 2a. There is no connection: the app keeps the change and sends it when the connection returns.
- 1b. The participant has another study on the phone: the app offers to copy the availability of that study (FR-84), its intervals with their weekdays or "any time". The copy becomes the availability of this study only and the two can differ afterwards.
- 1a. The intervals leave no room for an activity window: the affected prompts become `unplanned` with the reason `outside_availability`.
- 1c. The participant chooses "any time": requests may arrive at any time within the hours of the study's activities, and the intervals are not used while the choice is on. The app says so in one line.

Postconditions: `availability` holds the participant's intervals, or the participant is marked "any time", and the next plan respects them.

### UC4 Receive an activity

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | Learn that an activity is waiting and open it |
| Preconditions | The participant has joined the study and accepted the consent. The scheduler has planned a prompt for the participant |
| Trigger | The planned time of the prompt arrives, or the participant opens the app |
| Related requirements | FR-06, FR-07, FR-08, FR-19, FR-21, FR-54, FR-83, FR-108, NFR-07, NFR-22, NFR-23, NFR-52 |

Main success scenario:

1. The active scheduler replica reaches the planned time of a prompt, checks that it holds the lease and marks the prompt as sent.
2. The scheduler asks the push notification service to deliver a notification with no participant data.
3. The phone shows the notification.
4. The participant opens the notification, or opens the app and taps the main action of the card for the open request on the Today screen (FR-108). The app reports `prompt.shown_at` and `prompt.opened_at`.
5. The app shows the activity screen: one block above the choice of how to record, with the researcher's instruction and every warning of the activity (the privacy guidance and the location notice), the warnings collapsed into one line that opens the full text (FR-21), and then the accepted entry types.

Extensions:

- 3a. The push is not delivered: the local notification scheduled from the 24-hour plan fires, and it is cancelled by prompt id if the push arrives or the prompt is answered.
- 3b. Neither notification arrives: the app fetches the pending prompts when the participant opens it (step 4).
- 1a. The scheduler leader fails: the standby takes the lease within 20 s and continues from the stored plan. One notification may be sent twice.
- 4a. The phone has no connection: the app reports the times when the connection returns.
- 4b. The notification belongs to a study other than the current one: the app switches to that study and opens the activity (UC21).
- 4c. The participant opens the app without a notification: the Today screen shows one main card for the open request, with the instruction, the accepted entry types, the expected effort ("about N min") and the closing time as plain text, and one main action. Free entries are a secondary action below the card, and the sync status is an icon with the number of entries waiting (UC5, 1b; UC6, 5a).
- 3c. The notification is the answer to a join request (approved or declined, FR-127) or a pool invitation: it is not an activity prompt, carries no study name and opens the matching screen.
- 1b. The prompt was requested by the researcher with "send now" (UC28): it arrives like any other prompt, at the slot the scheduler found.
- 3d. The phone is offline when the prompt is due: the Today screen shows the prompts that are due from the plan kept on the phone (FR-08).
- 4d. No request is open: the Today screen shows no card for a request. When the study allows free entries, the free entry is the main action (UC5, 1b).

Postconditions: The prompt is marked as sent and its shown and opened times are stored.

### UC5 Record an entry

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | Record an observation as text, photo, video, audio, a scale value, a choice or a drawing |
| Preconditions | The participant has joined the study. An activity is open, either from a prompt or as a free entry where the activity allows it |
| Trigger | The participant starts a recording from the activity screen |
| Related requirements | FR-09 to FR-14, FR-17, FR-21, FR-122 to FR-124, FR-56, FR-58, FR-59, FR-60, FR-61, FR-107, FR-108, FR-110, NFR-40 |

Main success scenario:

1. The participant picks one of the entry types the activity accepts.
2. The participant records the content. A video stops at 2 minutes.
3. The app creates the entry UUID and the SHA-256 hash of the content, and stores the entry in the local queue with `recorded_at` from the phone clock. The server later adds `received_at`. When the activity requests location, UC5b extends this step.
4. For media, the app asks the API for a signed upload URL and sends the file straight to object storage (the API creates a `media_object` with status `pending`).
5. The app sends the entry to the API.
6. The API checks that the media objects exist, writes the entry and its `entry.created` event in one transaction and waits for the synchronous commit.
7. The API confirms the entry and the app marks it as sent.
8. The media worker processes the files in the background.

Extensions:

- 4a. The upload fails or the URL has expired: the app requests a new URL and uploads again.
- 5a. There is no connection, or the request fails: the entry stays in the queue and UC6 applies.
- 6a. The commit does not return successfully: the API does not confirm, the app resends the entry with the same UUID later.
- 8a. Media processing keeps failing after the retries at 5, 30 and 120 s (NFR-90): the object is marked `failed`, the original is kept and the researcher can retry from the dashboard.
- 1a. The activity allows free entries and the daily cap is reached: the app refuses a further free entry for that day. The app lists only the activities that allow free entries and shows how many remain today (FR-13).
- 3a. The phone clock is wrong: both `recorded_at` and `received_at` are shown in the dashboard so that the difference is visible.
- 1b. The participant starts a free entry from the Today screen, where it is a secondary action beside an open request and the main action when no request is open (FR-108, UC4 4d). The daily cap of 1a applies.
- 2b. The entry type is scale: the app shows the response scale defined for the activity (FR-107). Numbers, faces and text labels appear as a vertical list of large options, all visible at once, and the slider as a scale from 0 to 100. Faces differ by shape and use one hue. The app keeps the value chosen together with a copy of the scale as shown (type, number of points and labels).
- 2c. The entry type is drawing (FR-124, UC32): the participant chooses a white sheet or a photo as the background and draws with the finger. The app saves the drawing as a PNG.
- 2d. The entry type is photo or video and the activity accepts the gallery (FR-123): the participant picks a file from the gallery. The app keeps the original capture date and marks the entry as from the gallery.
- 2e. The entry type is choice: the participant picks one option, or several when the activity allows it, from the options defined in the dashboard.
- 3c. The activity requests a route: a banner says that the route is recorded every 30 s while the screen is open (UC31).
- 3d. The entry has a location: the app looks up the weather at the position rounded to about 1 km (FR-122). If the lookup fails, the entry is saved without weather and the participant sees no error.
- 3b. The app has saved the entry on the phone: it shows a short confirmation animation with no points, scores, badges or streaks, whether or not the entry has been sent (FR-110). When the system's reduced-motion setting is on, the confirmation is static.

Postconditions: A confirmed entry is stored on two database nodes, its files are in object storage with 3 copies, and it cannot be edited through the API.

### UC5b Attach location

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | Keep where an entry was recorded, when the study asks for it |
| Preconditions | UC5 is in progress and the activity requests location |
| Trigger | UC5 reaches step 3 for an activity with the location flag |
| Related requirements | FR-12, FR-61, FR-121, FR-122 |

Main success scenario:

1. The app asks the participant's permission and attaches the coordinates to the entry.
2. The media worker keeps the location metadata of the media files for that activity.

Extensions:

- 0a. The activity does not request location: UC5b does not run, the app collects none, and the media worker strips GPS and other metadata from photos, videos and audio.
- 1a. The participant denies the location permission: the entry is stored without coordinates and the dashboard shows that location is missing.
- 1b. The activity also asks for a route (`track_route`): the route is attached as UC31 describes.
- 1c. The entry has a location: the weather at that position (temperature, precipitation, wind and WMO code) is attached to the entry. An entry with no location has no weather.

Postconditions: The entry has coordinates only when the activity requested them and the participant allowed them.

### UC6 Send entries recorded offline

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | Get every entry to the server without duplicates, even after the phone had no connection |
| Preconditions | One or more entries wait in the local queue |
| Trigger | The connection returns, or the participant opens the app |
| Related requirements | FR-15, FR-16, FR-17, FR-18, FR-55, FR-56, FR-57, FR-62, FR-70, NFR-02, NFR-03 |

Main success scenario:

1. The app detects the connection and takes the oldest queued entry.
2. The app uploads any pending media (UC5 step 4).
3. The app sends the entry with its original UUID, hash and `recorded_at`.
4. The API inserts the entry (`ON CONFLICT DO NOTHING`) and confirms with 200 after the synchronous commit.
5. The app removes the entry from the queue and moves to the next.

Extensions:

- 4a. The UUID exists for the same participant with the same hash: the API answers 200 and the app treats the entry as sent.
- 4b. The UUID exists with a different participant or hash: the API answers 409, the app keeps the entry and reports the problem to the participant.
- 4c. The entry arrives after the activity window: the prompt is already `expired`, and the API still accepts the entry with its original `recorded_at` and keeps its link to the prompt.
- 3a. A gateway or an API replica fails: the app repeats the request on the other gateway or replica.
- 3b. Two logical nodes are down and the server accepts no writes: the entry stays in the queue until a quorum returns.
- 3c. The app is uninstalled with entries still queued: those entries are lost, a declared limitation. The app shows how many are waiting.
- 2a. The upload URL has expired: the app requests a new one. Objects left `pending` for 7 days are deleted.
- 5a. Entries wait in the queue: the sync status on the Today screen is an icon with the number of entries waiting. Tapping it opens an explanation of what waiting means and what the app does about it, and the icon stays visible for as long as any entry waits (FR-18).

Postconditions: Every sent entry exists once on the server with its original recording time.

### UC7 Review own entries

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | See what the participant has recorded and whether it has been sent |
| Preconditions | The participant has joined a study |
| Trigger | The participant opens the entries screen |
| Related requirements | FR-20, NFR-38 |

Main success scenario:

1. The app lists the participant's entries from the local queue and from the API, newest first.
2. Each entry shows its type, its recording time and its status (waiting, sent).
3. The participant opens an entry to see its content.

Extensions:

- 1a. There is no connection: the app shows the local queue and the entries it already holds.
- 1b. An erasure is scheduled for the study (UC20): the app lists no entries of that study.
- 3a. The participant tries to change an entry: the app offers no edit, because the API has no operation to edit a confirmed entry.

Postconditions: None. The use case only reads, and the participant sees only their own entries.

### UC18 Join the volunteer pool

| Field | Content |
|---|---|
| Primary actor | Participant (as pool member) |
| Goal | Receive invitations to studies near the participant without first joining one |
| Preconditions | The app is installed and has a connection. Joining a study is not required |
| Trigger | The participant chooses the volunteer pool on the welcome screen or in the app settings |
| Related requirements | FR-73, FR-74, FR-75, FR-86, NFR-57, NFR-68 |

Main success scenario:

1. The app explains what the pool is, what is asked, who sees what (nobody sees the profile; researchers see counts of 5 or more) and how to leave.
2. The participant chooses to join and picks a concelho from the list of the 308 Portuguese municipalities. The app does not use the phone's location.
3. The participant may fill the freguesia, age band, gender, occupation, usual means of travel and languages. Each field has the answer "prefer not to say".
4. The app asks the API to create the pool member. The API creates a random 256-bit credential and stores its SHA-256 hash with the profile and the push token. The app keeps the credential in the phone's secure storage.
5. The app confirms the membership and that invitations are active.
6. Later the participant can open the pool settings to see and edit the profile, pause invitations with a switch, or leave the pool.

Extensions:

- 2a. No concelho is chosen: the app does not save the profile. The concelho is the only required field.
- 4a. There is no connection: the app asks the participant to try again.
- 6a. The participant leaves the pool: the API deletes the profile and the credential at once, with no waiting period, and the invitation records lose their reference to the member. The counts are kept.
- 6b. The participant pauses invitations: no invitation is sent, and the member is left out of the counts that researchers see (proposed here).

Postconditions: A `pool_member` row exists with no name, email address or phone number, or, after 6a, it no longer exists. Backups lose a deleted profile within 7 days.

### UC20 Erase own data in the app

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | Have the participant's data in one study erased without asking the team |
| Preconditions | The participant has a participation on this phone, in a running or a closed study, and the phone has a connection |
| Trigger | The participant chooses "Erase my data in this study" in the study screen, or "Erase all my data" in the app settings |
| Related requirements | FR-80, FR-81, FR-103, FR-106, FR-44, FR-85, FR-87, NFR-44, NFR-70 |

Main success scenario:

1. The app states what happens now (including that from today the data no longer goes into the backups), what happens after 7 days (no copy remains, because the backups made before the request have expired) and that exports the team already made cannot be recalled.
2. The participant types the confirmation word (APAGAR) and confirms.
3. The API sets the participation to `erasure_scheduled`, stores the time of the request and the due time (7 days later) and writes the request to the audit log with the actor type participant.
4. At once the scheduler plans no more prompts for the participant, the data is hidden from the research team and left out of exports, and the next daily dump and bucket copy leave out the participant's rows and files. The app deletes the queued entries of that study from the phone and shows that the data will be erased on the due date, with a button to cancel the erasure and nothing else active.
5. After 7 days the system runs the permanent erasure, with the mechanism of UC17: identity, entries, the answers to the study questions, the device hash, the link to an account and every copy of the files on the three database nodes and the three object storage copies. It removes the device token and writes the erasure to the audit log with the actor type system.
6. The backups made before the request were kept 7 days and have expired by the due time, so no backup holds the data. There is no further period for backups.

Extensions:

- 5a. The participant cancels before the due time: the participation returns to the state it had, the data is visible again and goes back into the backups from the next daily backup, requests resume from the next nightly plan and the cancellation is written to the audit log with the actor type participant.
- 5c. A restore from backup took place during the 7 days: the backups hold no row or file of the participant, so the restored system has no participation for this person. The app finds that its device token is no longer known and says so. The data cannot come back from backup. If the participant then wants to cancel the erasure, the cancellation cannot restore anything, and the person can only join the study again with a new code as a new participant. The system job finds nothing to erase on the due date and only writes the audit row. This is the cost of decision D5, and it is acceptable because the participant asked for the erasure.
- 5b. A database node is down at the due time: the erasure is applied to that node when it rejoins and the system retries.
- 2b. The confirmation word is missing or wrong: the API answers `422 confirmation_required` and nothing changes.
- 2c. The participant declined the invitation: there is nothing to erase and the API answers `409 erasure_not_applicable`.
- 2a. There is no connection: the app cannot start the erasure, says so and deletes nothing from the phone (proposed here).
- 1a. The participant chose "Erase all my data": the app does the same for every study on the phone, each with its own request and due date, leaves the volunteer pool (UC18, 6a), removes the local credentials and queue, and returns to the welcome screen. When the phone is signed in to an account, the app first asks whether to delete the account as well (UC27).
- 3a. The participant asked for the erasure of a study that is closed: the steps are the same.

Postconditions: After step 4 the data is out of reach of the team and out of the new backups. After step 5 the identity, entries and files are gone from the live system, and by step 6 no backup holds them. The audit log keeps only the participant id. Exports made before step 3 are not recalled.

### UC21 Switch between studies on one phone

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | Move between the studies the participant takes part in and miss no request |
| Preconditions | The participant has joined two or more studies on this phone. The phone holds one device token for each |
| Trigger | The participant opens the Studies tab or opens a notification |
| Related requirements | FR-82, FR-83, FR-84, FR-05, NFR-52 |

Main success scenario:

1. The main screens name the current study in a plain line above the title. The Studies tab carries a numeric badge with the open requests of the other studies.
2. The participant opens the Studies tab. It lists the studies on the phone as cards, each with its state (running, closed, or erasure scheduled with its date) and its number of open requests, and offers "join another study" (UC1) and the app settings. Each card links to the study detail.
3. The participant taps a card. The app makes that study current, loads it with its own token (today's requests, entries, hours) and opens the Today screen.

Extensions:

- 3a. A notification arrives for a study other than the current one: opening it switches to that study and opens the request (UC4, 4b).
- 3b. The chosen study has an erasure scheduled: the app shows the pending state with the button to cancel (UC20) and nothing else.
- 3c. The participant opens the hours of the chosen study: the app offers to copy the hours of another study (UC3, 1b).

Postconditions: The current study is the one chosen. Nothing is sent or changed on the server by the switch.

### UC22 Leave a study and keep the data

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | Stop taking part in a study without erasing what was already sent |
| Preconditions | The participant has an active participation in a study on this phone and the phone has a connection |
| Trigger | The participant chooses "Leave the study" in the study screen |
| Related requirements | FR-79, FR-87, FR-106 |

Main success scenario:

1. The app explains that no more requests will arrive, that the entries already sent stay in the study under the alias, and that erasure is a separate choice (UC20).
2. The participant confirms.
3. The API sets the participation to `withdrawn`. The scheduler plans no further prompt for the participant, and prompts planned and not yet sent are cancelled.
4. The researcher sees the participant as having left the study.

Extensions:

- 3a. There is no connection: the app asks the participant to try again.
- 4a. The participant later wants the data erased: UC20 applies to a participation that has left the study, or that the team removed (UC10, 4d).
- 4b. The participant later wants to come back: the person scans or types a code of the study again, and the check of UC1 (3f) finds the participation and offers to return to it with the same pseudonym and data (FR-106).

Postconditions: The participation is `withdrawn`, the entries already sent are unchanged and no new prompt is planned.

### UC25 Create a participant account (optional)

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | Be able to recover the studies on a new phone and to avoid joining the same study twice from another phone, without any study depending on it |
| Preconditions | The app is installed and has a connection. Taking part never required an account. For the email method, the platform can send mail (in the course project, to the local mail catcher). Google sign-in is available only when the deployment turns it on |
| Trigger | The participant chooses "Create account (optional)" in the settings or after joining a first study, or the card of a study code that requires an account asks for one (UC1, 3e) |
| Related requirements | FR-96, FR-97, FR-98, FR-99, FR-101, FR-104, FR-95, NFR-57, NFR-75, NFR-76, NFR-77, NFR-78, NFR-79, NFR-80 |

Main success scenario (recovery code, the default method):

1. The app says what an account gives (recover the studies on a new phone, not join a study twice from another phone, see and delete one's data without this phone, use the pool on several devices), that nobody in the studies sees the account, that the platform can link the participations of one account, and offers three methods: "Create with a recovery code" (recommended, no email), "Use email" and "Continue with Google".
2. The participant chooses the recovery code.
3. The API generates a code of 16 characters in four groups (for example FN7Q-K2XM-9TRB-4WHD), stores an Argon2id hash and a keyed lookup value in a new `participant_account`, and returns the code once.
4. The app shows the code in large type with "Copy" and "Save as a file" and a warning that without the code, and without another method, the account cannot be recovered. "Finish" stays disabled until the participant ticks that the code was saved.
5. The participant finishes. The app sends the device tokens of the studies on the phone, and the API links those participations to the account (FR-104) and, when the phone holds a pool credential, the pool membership. The API gives the phone an account token, which the app keeps in secure storage, and writes the creation to the audit log.

Extensions:

- 2a. The participant chooses email: the app asks for the address, the API sends a 6-digit code through the platform's mail server, and the app shows "We sent a code to t***@example.pt", six boxes and "Resend in 0:42". The code is valid for 10 minutes and allows 5 attempts; a second code can be asked for after 60 seconds and at most 5 per hour. When the code is right the API creates the account with the address stored encrypted and a lookup value, and the flow continues at step 5. The answer to the request is the same whether or not the address already has an account.
- 2b. The participant chooses Google (only when on): the app obtains a Google sign-in token and the API verifies it against Google's public keys, with the issuer, audience, expiry and nonce, and keeps only the subject identifier. The flow continues at step 5.
- 2c. The address, or the Google identity, already belongs to an account: the person is signed in to that account, as in UC26, and the participations on this phone are linked to it. The app says that it signed in to an existing account.
- 5a. The account already has a participation in a study that this phone also holds: the account keeps its participation, the one on this phone stays unlinked, and the app tells the participant, who can leave the study on this phone.
- 4a. The participant leaves before ticking the box: no account is active and the code is discarded. A pending account is deleted by the system after 24 hours (proposed here).
- 6a. Later the participant adds a second method in the account settings, for example an email address to an account made with a recovery code (the 6-digit code is needed), or removes a method while at least one remains.
- 1a. The card of a study code that requires an account sent the participant here: after step 5 the app returns to the invitation card (UC1).
- 3a. There is no connection: the app asks the participant to try again.

Postconditions: An account exists with one sign-in method. The participations on the phone, and the pool membership if there is one, are linked to it. The phone holds an account token. Researchers see nothing of the account.

### UC26 Restore the participations on a new phone

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | Get the studies back on a new phone without asking a researcher |
| Preconditions | The participant has an account (UC25) and still has at least one sign-in method. The app is installed on the new phone, which has a connection |
| Trigger | The participant chooses "I already have an account" on the welcome screen or on the join screen |
| Related requirements | FR-100, FR-98, FR-99, FR-104, FR-02, NFR-46, NFR-75, NFR-76, NFR-77, NFR-79, NFR-80 |

Main success scenario:

1. The app shows the three methods under "Sign in to your account", and the participant picks the recovery code and types it.
2. The API finds the account by the keyed lookup value and checks the Argon2id hash, counting the attempt per IP address and per account.
3. The API gives the new phone an account token. For each participation linked to the account it issues a new device token that replaces the one of the old phone, which stops working. A linked pool membership gets a new pool credential.
4. The app stores the tokens in secure storage and shows "Account recovered": the studies brought back (including a participation whose erasure is scheduled, with its date and the way to cancel it), the pool membership, a note that the hours are kept and that notifications must be allowed again on this phone.
5. The participant continues to the Today screen. The app asks for the notification permission and registers the push token of the new phone for each participation.

Extensions:

- 1a. The participant chooses email or Google: the 6-digit code (UC25, 2a) or the Google token (UC25, 2b) replaces the recovery code in step 1, and the flow continues at step 3.
- 2a. The code is wrong, or the account does not exist or was deleted: the API gives the same generic error and counts the attempt. After repeated failures the delay grows and the address is limited.
- 3a. A participation was erased before: it does not come back.
- 3b. The old phone is still in use: its next request is refused, because its token no longer works, and the app there says that the participation moved to another phone.
- 3c. The participant lost the recovery code and has no other method: the account cannot be recovered. The participations stay on the old phone, and a researcher can issue a new invite code for the same participant (UC10, 4b).

Postconditions: The new phone holds a device token for each participation of the account, and the old phone holds none that works. The audit log has a row for the sign-in on a new phone.

### UC27 Delete the account

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | Remove the account and, if wanted, all the data of the studies |
| Preconditions | The phone is signed in to an account and has a connection |
| Trigger | The participant chooses settings, account, "Delete the account", or accepts the offer made by "Erase all my data" (UC20) |
| Related requirements | FR-102, FR-103, FR-81, NFR-80, NFR-44 |

Main success scenario:

1. The app explains that deleting the account removes the sign-in data and the links at once, that the studies stay as they are, and offers "Also delete the data of all my studies", off by default.
2. The participant confirms.
3. In one transaction the API deletes the account, its sign-in data (recovery code hash, email address and lookup value, Google subject identifier, pending email codes and account tokens) and every link to a participation and to the pool membership. It writes the deletion to the audit log.
4. The app removes the account token. The participations keep working with their device tokens.

Extensions:

- 2a. The participant ticked "Also delete the data of all my studies": in the same transaction the API schedules the erasure of UC20 for every participation linked to the account, on any phone, each due in 7 days and left out of the backups from that moment, and deletes the linked pool membership. The app lists the due dates. A phone that holds the token of a participation can cancel its erasure before the due date.
- 3a. There is no connection: the app cannot delete the account and says so. Nothing is deleted.
- 3b. Backups made before the deletion keep the account for up to 7 days, as for a pool profile.

Postconditions: No account row, sign-in data or link remains. The participations remain, or are scheduled for erasure when the option was ticked.

### UC31 Record a route

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | Keep the path walked while an entry is recorded, when the study asks for it |
| Preconditions | The activity has the route option (`track_route`) and location is requested. The participant has the activity open (UC5) |
| Trigger | The participant opens the record screen of such an activity |
| Related requirements | FR-121, FR-12, NFR-85 |

Main success scenario:

1. The app asks for the location permission, for foreground use only, and shows a banner that tells the participant that the route is recorded every 30 s while the screen is open.
2. The app records the position every 30 s while the record screen is open.
3. The participant saves the entry. The app sends the route with the entry, at most 2,000 points.
4. The API stores the route with the entry. The dashboard draws it on a map for the researchers of the study, and each opening of the route is written to the audit log.

Extensions:

- 1a. The participant refuses the location permission: the entry is saved with no route and the dashboard shows that the route is missing.
- 3a. The route has more than 2,000 points: the app thins it to 2,000 before sending.
- 3b. The API receives points outside the time window of the entry: it refuses them.
- 2a. The participant leaves the screen or the app goes to the background: recording stops. The app does not track in the background.

Postconditions: The entry holds a route only when the activity asked for it and the participant allowed it.

### UC32 Draw an entry

| Field | Content |
|---|---|
| Primary actor | Participant |
| Goal | Record an observation as a drawing |
| Preconditions | The activity accepts the drawing type (UC5) |
| Trigger | The participant picks the drawing type on the activity screen |
| Related requirements | FR-124, FR-09 |

Main success scenario:

1. The participant chooses a white sheet, or a photo from the camera or the gallery, as the background.
2. The participant draws with the finger, choosing a colour and a line width, with undo and clear.
3. The participant saves. The app exports the drawing as a PNG and queues the entry as in UC5, step 3.
4. The dashboard shows the drawing over its background, and the export holds it in `media/drawing/`.

Extensions:

- 3a. The phone is offline: the entry waits in the queue (UC6).
- 1a. The participant cancels before saving: nothing is queued.

Postconditions: A confirmed drawing is stored as an entry of type drawing with a PNG file.

## Researcher use cases

### UC8 Create and configure a study

| Field | Content |
|---|---|
| Primary actor | Researcher |
| Goal | Set up a study that the scheduler can plan |
| Preconditions | The researcher has an account and is signed in |
| Trigger | The researcher chooses to create a study |
| Related requirements | FR-22, FR-23, FR-26, FR-30, FR-39, FR-69, FR-76, FR-112, FR-125, NFR-34, NFR-35 |

Main success scenario:

1. The researcher enters the title, a description, the start and end dates and the time zone of the study. The study starts as `draft`.
2. The researcher chooses the schedule style: `fixed`, `balanced` or `varied`.
3. The researcher sets `max_prompts_per_day` and `max_prompts_per_slot`. The form says that a suggested slot cap is calculated from the number of participants and their availability; the dashboard does not yet compute that value (FR-26, partly implemented).
4. The researcher optionally adds collaborators and chooses how to recruit: with personal invite codes, which are always available (UC10), with a study code for a poster (UC23), and optionally from the volunteer pool, whose criteria are set after the study exists (UC19).
5. The researcher optionally defines questions for the participants (FR-112): single choice, multiple choice, yes or no, or short text. Every participant who joins is shown them after the consent and may leave them unanswered.
6. The API creates the study with the researcher as owner and writes the change to the audit log.
7. When activities and participants are ready, the researcher starts the study, which becomes `running`. The scheduler plans prompts only for running studies. The researcher closes the study when it ends, and it becomes `closed`.

Extensions:

- 3a. The slot cap is lower than needed for the number of participants: the dashboard warns that prompts may be left `unplanned` with the reason `slot_cap`.
- 4a. A collaborator has no account: an administrator creates one first (UC14).
- 7a. The study cannot start: the API answers `409 study_not_ready` until the study has at least one activity, a non-blank consent text, a start date not after the end date and an end date not before today in the study's time zone. The start date and the time zone stay editable while the study is `draft`.
- 7b. The end date has passed: the study closes by itself and the audit log records `study_closed` with the reason `ends_on_passed` (FR-125). Until it closes, the dashboard shows the study as waiting to close.
- 5b. The researcher edits the consent text of a study that already has participants: the dashboard warns that it creates a new consent version that participants have to read again (UC2, 4b).
- 1a. The session has expired: the dashboard uses the refresh token and, if it was reused or revoked, asks for a new sign in.
- 5a. The researcher changes the questions while the study is running: the change is written to the audit log, applies to the participants who answer after it and never edits an answer already given. The dashboard warns, when a short text question is added, that the answers are free text and can contain personal data.

Postconditions: A study exists with its time zone, style and limits, and the researcher is its owner.

### UC9 Define activities and schedule rules

| Field | Content |
|---|---|
| Primary actor | Researcher |
| Goal | Define what participants are asked to record and when |
| Preconditions | A study exists and the researcher is a member |
| Trigger | The researcher adds or changes an activity |
| Related requirements | FR-24, FR-25, FR-27, FR-50, FR-111, FR-118, FR-120, FR-121 |

Main success scenario:

1. The researcher names the activity and writes the instruction, with the guidance on what not to record.
2. The researcher selects one or more entry types, the expected effort per entry in minutes and whether location is requested.
3. The researcher sets the time window, the number of prompts per day and the minimum gap in minutes.
4. The researcher decides whether free entries are allowed and their daily cap.
5. The dashboard shows the expected effort per participant and per day.
6. The researcher saves. The change applies from the next nightly plan, which the scheduler runs in UC9b; the plan of the current day is not changed.

Extensions:

- 3a. The minimum gap does not fit in the window: the dashboard warns, and the search leaves some of the prompts `unplanned` with the reason `min_gap_infeasible`.
- 2b. The researcher selects the choice type: the researcher writes the options in an editor that shows a preview of what the participant will see (FR-24).
- 2c. The researcher turns on the route option (`track_route`): the app records a route for this activity (UC31).
- 4a. The researcher saves the activity as a template (UC30) or creates the activity from a template.
- 6a. The researcher uses "Enviar agora" in the activity list or editor to send the activity at once to chosen participants (UC28).
- 5a. The expected effort of a day is high: the dashboard shows it so that the researcher can reduce it. It sets no limit.
- 2a. The researcher selects the scale type: the researcher defines the response scale (FR-111). The type is numbers (2 to 11 points, including 0 to 10), faces (3 or 5 points), text labels (3, 5 or 7 points) or a slider from 0 to 100. The researcher sets the number of points (not for the slider), the labels of the two ends and, for an odd number of points, an optional middle label. No scale is preset. The dashboard shows what the participant will see and says that the answers are ordinal, to be compared with medians and percentages and not with means.

Postconditions: The activity is stored with its entry types, location flag and schedule rules.

### UC9b Plan prompts (constraint scheduler)

| Field | Content |
|---|---|
| Primary actor | Scheduler (system) |
| Goal | Produce a valid plan of prompt times for each participant, spread over the day |
| Preconditions | The study has activities, participants and availability. One scheduler replica holds the lease |
| Trigger | The nightly run for the next day, or a change of availability (UC3) during the day |
| Related requirements | FR-35, FR-45 to FR-53, NFR-22, NFR-25, NFR-26 |

Main success scenario:

1. The scheduler builds one variable for each prompt to plan, with domains of 15-minute slots inside the availability and the activity window. The availability of a participant on the plan date is the union of the intervals whose weekdays include that date, or the whole activity window when the participant chose "any time" (FR-46).
2. It applies node consistency, runs AC-3 over the minimum-gap constraints, which only reports the prompts that clash and removes nothing, and adds "not planned" to every domain.
3. It searches with backtracking, MRV, LCV and forward checking, honouring `max_prompts_per_day`, `max_prompts_per_slot` and the weighted slot capacity of the platform, which starts from the load that the other running studies already have on that date.
4. It scores valid plans with the study's schedule style and keeps the best one.
5. It stops when the search is complete or after 10 s per study.
6. It stores the prompts, with `unplanned_reason` for each prompt left unplanned, and the dashboard shows the result.
7. It sends the prompts at their planned times (UC4) through the push notification service.

Extensions:

- 5a. The time limit cuts the search: the best plan found is kept, the run is recorded as cut and prompts at "not planned" get the reason `search_cut`.
- 6a. A prompt was removed before the search: `outside_availability`, or `min_gap_infeasible` when the sent prompts leave it no slot. When two prompts of a participant clash, the search decides which one is left out and gives it `min_gap_infeasible`. A prompt over the daily limit gets `daily_cap`, and one left out by the slot limit or the weighted capacity gets `slot_cap`.
- 1a. A replan for one participant during the day: only that participant's remaining prompts are searched again, with sent prompts fixed.
- 1b. The leader fails during planning: the lease expires after 15 s and the standby takes over in under 20 s, then plans again from the stored state. The unique key on `prompt` prevents duplicates.

Postconditions: A valid plan is stored with no hard constraint violated, and unplanned prompts have a reason.

### UC10 Invite participants

| Field | Content |
|---|---|
| Primary actor | Researcher |
| Goal | Add participants to a study and give them access on their phones |
| Preconditions | A study exists and the researcher is a member |
| Trigger | The researcher adds a participant |
| Related requirements | FR-28, FR-29, FR-38, FR-71, FR-87, NFR-42 |

Main success scenario:

1. The researcher enters an alias, and optionally a name and an email address.
2. The API creates the `participant` row and, when given, the `participant_identity` row.
3. The API generates an invite code of 12 characters, stores only its hash and shows the code once, as text and as a QR code (FR-71).
4. The researcher gives the code to the participant outside the platform.

Extensions:

- 4a. The code expires after 7 days unused: the researcher issues a new code for the same participant.
- 4c. The researcher wants to recruit many people with a poster or a leaflet: a study code (UC23) is used instead of one personal code for each person.
- 4b. The participant changes phone: the researcher issues a new code for the same participant row, which links the new phone and keeps the history. When the new phone accepts the code, the token of the old phone stops working (FR-29). A participant who has an account does not need the researcher: UC26 brings the participation back on the new phone.
- 4d. The researcher removes a participant from the study, with the action "Retirar do estudo" on the participant page or in the menu of the list, which explains what it does and asks for a confirmation (FR-29). The API sets the participation to `removed`, as if the participant had left, but by decision of the team: the scheduler plans no further prompt, prompts planned and not yet sent are cancelled, and the entries already sent stay under the alias. The app shows the participant that the team removed them, and the participant can still erase the data (UC20). The person cannot join the study again with a code. The removal is written to the audit log.
- 2b. The list of participants shows how each participant entered (QR code, typed code, pool or study code) and the state of a participant who left the study, was removed by the team or whose erasure is scheduled (FR-87). For a scheduled erasure it shows the alias, the state and the date, and none of the participant's data.
- 2a. The researcher opens the identity of a participant later: only the study owner and administrators can, and the read is audited.

Postconditions: The participant exists under an alias with an unused invite code.

### UC11 Follow adherence and entries in real time

| Field | Content |
|---|---|
| Primary actor | Researcher |
| Goal | See how participants are responding while the study runs |
| Preconditions | The study is running and the researcher is a member |
| Trigger | The researcher opens the study dashboard |
| Related requirements | FR-31 to FR-36, FR-63, FR-113, FR-114, NFR-31, NFR-32, NFR-84 |

Main success scenario:

1. The dashboard loads the entries and the adherence of the study from the REST API and opens a server-sent events connection.
2. When an entry is confirmed, an event tells the dashboard what changed and the dashboard reads the new data.
3. The researcher sees, for each participant and day, the prompts planned, shown, opened and answered, and the unplanned prompts with their reason.
4. The researcher opens entries, which show `recorded_at` and `received_at`, thumbnails for photos and players for audio and video.
5. For each media file the API issues a signed URL valid for 10 minutes and writes the issue to the audit log.

Extensions:

- 2a. The connection drops because a replica or gateway failed: the dashboard reconnects after a random delay of 1 to 5 s and reloads the entries received since the last one it showed, removing duplicates by entry id.
- 4a. A media object is `failed` or still processing: the dashboard shows its status, offers a retry for failed objects and does not offer the original for download.
- 3b. The researcher opens the page of one participant: it shows the adherence as one matrix of study days by request slot, with the states answered, expired, sent and pending, and not yet sent, a row with the number of free entries for each day, a legend, and a summary with the percentage and the counts, for example "14 of 18" (FR-114). Each state has a mark as well as a colour.
- 4b. The researcher opens the timeline view of the entries (FR-113): one lane per participant on a shared time axis, a zoom between week, day and hours, and filters by participant, entry type, activity and tag. Selecting an entry shows its details on demand, with `recorded_at` and `received_at`. A request that was missed or has expired is a hollow marker in the lane of its participant.
- 1a. The researcher is not a member of the study: the API refuses the request.

Postconditions: None. The use case only reads.

### UC12 Tag and filter entries

| Field | Content |
|---|---|
| Primary actor | Researcher |
| Goal | Organise entries for analysis |
| Preconditions | The study has entries and the researcher is a member |
| Trigger | The researcher opens an entry or the filter panel |
| Related requirements | FR-33, FR-37, FR-113 |

Main success scenario:

1. The researcher creates a tag.
2. The researcher attaches the tag to one or more entries.
3. The researcher filters the entries by tag, participant, activity, entry type and date.
4. The dashboard shows the matching entries.

Extensions:

- 2a. The researcher detaches a tag: the label is removed and the entry is unchanged.
- 3a. No entry matches: the dashboard shows an empty list.
- 3b. The researcher works in the timeline view: the same filters apply there, and the lanes show only the matching entries (UC11, 4b).

Postconditions: `tag` and `entry_tag` rows reflect the researcher's choices. The entry content is unchanged.

### UC13 Export data

| Field | Content |
|---|---|
| Primary actor | Researcher |
| Goal | Take the data of a study out of the platform for analysis |
| Preconditions | The study has entries, whether it is running or closed, and the researcher is a member |
| Trigger | The researcher chooses to export |
| Related requirements | FR-64 to FR-67, FR-69, FR-115, FR-116, NFR-38, NFR-42 |

Main success scenario:

1. The researcher opens the export dialog. No option is selected.
2. The researcher starts the export.
3. The system produces a CSV with, for each entry, the participant alias, activity, prompt, entry type, content, `recorded_at` and `received_at`, whether it is from the gallery and its capture date, and the tags. For a scale entry it also records the scale type, the number of points, the labels as shown and the value chosen (FR-115). The full list of columns is in FR-64.
4. When the study defines questions, the export also holds a second CSV with one row for each answer (FR-116). No file contains identity, location or media files.
5. The system writes the export to the audit log with the content chosen.

Extensions:

- 1a. The researcher chooses to include location, media files or identity: each option is explicit, adds only its own content and is recorded in the audit log. The location option adds the coordinates, the weather and a file `routes.csv`. The media option adds the folders `photo`, `audio`, `video` and `drawing`. The identity option adds the name and email address.
- 3c. The system streams the ZIP, the download uses a ticket valid for 60 s, and cells that start like a spreadsheet formula are escaped. Media that cannot be exported are listed in `media/indisponiveis.csv`.
- 3a. A media file is not yet processed: the original is not exported and the export lists the file as unavailable.
- 3b. The export documentation states that scale answers are ordinal, and the export computes no mean or other statistic (FR-115).
- 1b. The researcher is not a member of the study: the API refuses the request.

Postconditions: The researcher holds a CSV file, and the audit log holds the export with its options.

### UC19 Recruit participants from the volunteer pool

| Field | Content |
|---|---|
| Primary actor | Researcher |
| Goal | Invite people from the volunteer pool who fit the study, without seeing who they are |
| Preconditions | The researcher is signed in and is a member of the study. The study is a draft or running |
| Trigger | The researcher opens "Invite from the pool" in the participants of the study |
| Related requirements | FR-76, FR-77, FR-78, FR-87, NFR-68, NFR-69, NFR-70 |

Main success scenario:

1. The researcher sets criteria over the pool fields: concelho, and optionally freguesia, age band, gender, occupation, usual means of travel and language.
2. The dashboard shows the number of members who match, and no member.
3. The dashboard shows a preview of the invitation card that the members will see, and that the invitation is valid for 7 days.
4. When the number is 5 or more, the researcher sends the invitations.
5. The API creates one invitation with the status `sent` for each matching member and writes one audit row with the researcher, the study, the criteria and the number sent.
6. The system sends each member a push notification with the fixed text of FR-77.
7. The members who accept join the study through UC1c, and the participant list shows their entry route as the pool (FR-87).

Extensions:

- 2a. Fewer than 5 members match: the dashboard shows "fewer than 5" and does not allow the send. The API refuses it as well.
- 4a. The study is still a draft: the researcher can send the invitations before the study starts. No prompt is planned until the study is running.
- 2b. The researcher changes one criterion and compares two counts of 5 or more: the dashboard allows it. This is a declared limitation.
- 7a. An invitation is not answered within 7 days: it becomes `expired`.
- 1a. The researcher is not a member of the study: the API refuses the request.

Postconditions: One invitation record for each member invited, which no researcher interface shows. The researcher has seen a count and never a profile.

### UC23 Create and manage a study code

| Field | Content |
|---|---|
| Primary actor | Researcher |
| Goal | Recruit many people with a poster or a leaflet, with one code that can be seen, printed, limited, switched off and replaced |
| Preconditions | The researcher is signed in and is a member of the study. The study is a draft or running |
| Trigger | The researcher opens "Invite codes" in the participants of the study and chooses to create a study code |
| Related requirements | FR-88, FR-89, FR-90, FR-91, FR-95, FR-87, FR-01, NFR-71, NFR-72, NFR-73, NFR-74 |

Main success scenario:

1. The researcher gives the code a name (for example "Cartaz no quiosque"), an end date and, if wanted, an entry limit (off by default, shown as "no limit") and a limit on entries per hour (off by default), and chooses whether the team approves each entry and whether the person must have an account. Approval is on by default and the account requirement is off. The dashboard says when to require an account: a public poster, where one account per person also stops the same person entering again from another phone. The dashboard explains the difference from a personal code: many people, a new pseudonym for each, visible again later.
2. The API creates the code, 8 characters in two groups of four, stores it readable and writes the creation to the audit log.
3. The dashboard shows the code, its QR code, its state, its uses (waiting, approved, declined, and the count against the limit, in which declined entries do not appear), its limit or "no limit" and its end date.
4. The researcher chooses the poster: one of five styles (Informative, Solid colour, Circle, Band and Minimal), which carry the same text, and what it shows for joining (the code, the QR code or both). The researcher checks the preview, which shows the poster as it prints on A4, and prints it. The poster has the study title, one sentence on what is asked, expected effort, the QR code or the code in large type or both, team and institution, end date for entries and the pseudonym line.
5. Later the researcher opens the list again and sees the code, its QR and the uses at any time.

Extensions:

- 3a. The researcher changes the limit (sets, changes or removes it), the per-hour limit, the end date, the account requirement or the approval setting: the change applies to new entries only and is audited. Switching approval off shows a warning that anyone who sees the poster can then join.
- 3b. The researcher switches the code off: new entries are refused with the generic error until the code is switched on again. People who already entered are not affected.
- 3c. The code was photographed or spread beyond the poster: the researcher regenerates it. The old code stops working at once, the new code takes its place on the poster, and the count of uses, the settings and the people who entered stay.
- 3e. The code has no entry limit (the default): it accepts entries until its end date, and with approval off the dashboard warns that anyone can then join without bound.
- 3d. The limit is reached or the end date passes: the code refuses new entries and the dashboard shows it as finished.
- 1a. The researcher is not a member of the study: the API refuses the request.

Postconditions: A study code exists with its settings, and every change is in the audit log. People join with it through UC1 and, when approval is on, wait for UC24.

### UC24 Approve or decline entries

| Field | Content |
|---|---|
| Primary actor | Researcher |
| Goal | Decide who enters the study through a study code, without learning who they are |
| Preconditions | A study code with approval on has at least one entry in `pending_approval`. The researcher is signed in and is a member of the study |
| Trigger | The researcher sees "people waiting for approval" among the items that need attention, or opens the study codes |
| Related requirements | FR-93, FR-94, FR-87, NFR-52, NFR-73 |

Main success scenario:

1. The dashboard lists the waiting entries. Each shows its order ("Person 1"), the time it arrived and the code used, and no alias, identity or answers to the study questions.
2. The researcher approves an entry.
3. The API sets the participant to `active`, assigns an alias, writes the approval to the audit log and tells the app with a notification that names no study. The person is counted as a participant from now on.
4. The scheduler plans requests for the participant from the next nightly plan.

Extensions:

- 2a. The researcher declines an entry: the API sets the participant to `declined`, deletes the consent, the answers to the study questions, the hours and the push token, writes the decision to the audit log and tells the app. The app tells the person plainly that the entry was not accepted. No entry or other research data exists for that person. The entry does not count against the limit of the code, so a place is freed.
- 1a. The code ends (the end of its end date) while entries are still waiting: the system declines them automatically, as in 2a, and writes each decline to the audit log with the actor type system. From 24 hours before the end the dashboard shows a reminder among the items that need attention, with the number of entries waiting and the time the code ends, so that the team can decide first.
- 3a. The notification is not delivered: the app asks the API when it opens and shows the result.
- 1b. The code is off or regenerated while entries wait: the waiting entries stay and can be decided.

Postconditions: Each decided entry is `active` with an alias or `declined`, and the decision is audited. A waiting entry received no request.

### UC28 Send an activity now

| Field | Content |
|---|---|
| Primary actor | Researcher |
| Goal | Ask one or more participants to answer an activity now, outside the nightly plan |
| Preconditions | The study is running and the researcher is a member. The activity exists. The chosen participants are active |
| Trigger | The researcher chooses "Enviar agora" on an activity |
| Related requirements | FR-118, FR-54, NFR-52 |

Main success scenario:

1. The researcher opens the dialog from the activities page or the activity editor and picks the active participants.
2. The API stores one request for each participant.
3. The scheduler places each request in the first 15-minute slot from now that respects the availability of the participant, the activity window, the minimum gap, the daily cap, the slot cap and the weighted capacity.
4. The scheduler sends the prompt at that slot. The participant receives it as in UC4.
5. The request list shows each request with its state.

Extensions:

- 1a. The study is not running: the API refuses the request.
- 1b. A chosen participant is not active: the API refuses that participant.
- 2a. A request for the same participant and activity is already pending: the API refuses the duplicate.
- 3a. No slot respects the rules: the request is recorded as `unplanned` and the request list shows the reason.

Postconditions: Each accepted request has a prompt at a valid slot or an `unplanned` record with its reason.

### UC29 Keep a field note

| Field | Content |
|---|---|
| Primary actor | Researcher |
| Goal | Keep notes made during fieldwork, outside any study |
| Preconditions | The researcher is signed in. The notebook is for researchers only |
| Trigger | The researcher opens the notebook (`/caderno`) |
| Related requirements | FR-119 |

Main success scenario:

1. The researcher creates a note with a title and a text. The note gets the time and, optionally, a position.
2. The researcher adds up to 10 photos or audio files.
3. The researcher saves. Only the owner can read the note.
4. The researcher finds notes later by text and by date, edits them or deletes them.

Extensions:

- 2a. More than 10 files: the dashboard refuses the extra files.
- 4a. Another researcher or an administrator asks for the note: the API refuses, because the note belongs to its owner.

Postconditions: The note belongs to its owner and is linked to no study.

### UC30 Reuse an activity as a template

| Field | Content |
|---|---|
| Primary actor | Researcher |
| Goal | Reuse an activity in another study |
| Preconditions | The researcher can edit the study that holds the activity and the study that receives the copy |
| Trigger | The researcher chooses "save as template" on an activity, or the template picker when creating one |
| Related requirements | FR-120, FR-24 |

Main success scenario:

1. The researcher saves an activity as a template with a name.
2. In another study the researcher opens the template picker in the activities page and chooses the template.
3. The system creates a new activity in that study from the template, which the researcher can edit.

Extensions:

- 1a. The name is already used by another template of the researcher, ignoring case: the API refuses it.
- 1b. The researcher has 50 templates: the API refuses a new one.

Postconditions: The template belongs to the researcher. Changing the new activity does not change the template.

### UC33 Review the study overview

| Field | Content |
|---|---|
| Primary actor | Researcher |
| Goal | See how the study is going without opening each page |
| Preconditions | The researcher is a member of the study |
| Trigger | The researcher opens the study (`visao-geral`) |
| Related requirements | FR-129, FR-32, UC11 |

Main success scenario:

1. The dashboard asks the API for the server-side aggregates of the study: counts for each day, the alerts and the role of the caller.
2. The dashboard shows the counts, the alerts and the actions that the role allows.
3. The researcher follows a link to the participants, the entries or the plan.

Extensions:

- 1a. The study has many days and activities: the number of requests stays the same, because the API aggregates the data.
- 2a. The study has ended and is waiting to close: the dashboard shows that it is waiting to close (UC8, 7b).

Postconditions: None. The page only reads data.

### UC34 Pair a phone with a team study

| Field | Content |
|---|---|
| Primary actor | Researcher |
| Goal | Let the researcher's own phone write in the team diary of a study |
| Preconditions | The study is of kind `team` and open. The researcher is a member of the study and has the app installed |
| Trigger | The researcher opens the paired phones page of the study (`telemoveis`) |
| Related requirements | FR-130, FR-131, FR-132, FR-140, NFR-92 |

Main success scenario:

1. The researcher asks the portal for a pairing code. The portal shows the code and a QR code, valid for 10 minutes and for one use.
2. In the app, the researcher opens the team area and scans the QR code (or types the code). The app sends the model of the phone as its label.
3. The API checks the code, marks it as used and issues a team device token. The app keeps the token in the secure storage of the phone.
4. The API creates the tab "Notas" for the researcher if the researcher has none. The app downloads the notebook of the team.
5. The portal lists the phone with its label and the time of its last use.

Extensions:

- 3a. The code is wrong, expired or already used: the API refuses it with `pairing_invalid`. After repeated failures from one IP address the API refuses further attempts for a while.
- 3b. The researcher is no longer a member, the account is locked or the study is closed: the pairing is refused.
- 5a. The researcher, a principal investigator or an administrator revokes the phone in the portal, or the researcher unpairs it in the app: the token stops working at once, and the notes already written stay in the notebook.

Postconditions: The phone holds a token for one study and one researcher. Pairing, and revocation, are in the audit log.

### UC35 Write a field note or record a conversation

| Field | Content |
|---|---|
| Primary actor | Researcher |
| Goal | Record what was seen or said in the field, with or without a network |
| Preconditions | The phone is paired with a team study (UC34) |
| Trigger | The researcher opens a tab of the team notebook in the app |
| Related requirements | FR-133, FR-134, FR-135, FR-136, FR-138, FR-139, NFR-91 |

Main success scenario:

1. The researcher opens one of their own tabs, or adds a tab, and starts a new note.
2. The researcher writes a title and a text, checks the date and time, and may add the location, the weather, photos, videos, audio files or a drawing.
3. The app saves the note on the phone at once. The note shows that it is waiting for the network.
4. When there is a network, the app uploads the attachments with signed URLs, then sends the note. The media worker processes the files.
5. The app downloads the notes and tabs of the other researchers, who read them in their own app and in the portal.

Extensions:

- 1a. The researcher starts a conversation instead of a note: the app records audio. While it records, the researcher types short marks, and each mark keeps the moment in the recording at which the researcher started typing it.
- 2a. The note has more than 20 attachments, or a file of an unsupported type or above its size limit: the app refuses the file.
- 4a. There is no network: the note stays on the phone and is sent later, tabs first and notes second. If one note fails, the others are still sent.
- 4b. Somebody edited the same note in the portal in the meantime: the API answers `diary_conflict` with the current note. The app keeps the researcher's text as a copy marked as a conflict copy and shows the current note.
- 4c. The note was deleted on the server: the API answers `diary_deleted` and the app keeps the text as a recovered copy.
- 5a. The researcher tries to rename, reorder or delete the tab of another researcher: the API refuses with `diary_tab_not_owner`.

Postconditions: The note is in the tab of its author with a version number. Created, changed and deleted notes are in the audit log.

### UC36 Read and edit the team diary in the portal

| Field | Content |
|---|---|
| Primary actor | Researcher |
| Goal | Read the notes of the whole team, correct them and take them out as data |
| Preconditions | The researcher is a member of a study of kind `team` |
| Trigger | The researcher opens the diary of the study (`diario`) |
| Related requirements | FR-136, FR-137, FR-133 |

Main success scenario:

1. The portal shows the tabs of every researcher and the notes of the selected tab, with the author, the time, the location, the weather, the marks and the attachments.
2. The researcher filters by researcher or tab and searches by text.
3. The researcher opens a note, edits the title, the text or the attachments and saves it.
4. The researcher exports the notes as JSON or CSV, with the same filters.

Extensions:

- 3a. The note changed since it was opened: the portal shows a conflict warning and does not overwrite the newer version.
- 3b. The researcher tries to rename or delete a tab of another researcher: the portal refuses (`diary_tab_not_owner`).
- 4a. The export includes deleted notes only when the researcher asks for them.

Postconditions: A saved edit raises the version of the note and is in the audit log. The phones receive it at their next sync.

## Administrator use cases

### UC14 Manage researcher accounts

| Field | Content |
|---|---|
| Primary actor | Administrator |
| Goal | Give researchers access to the platform and remove it when needed |
| Preconditions | The administrator is signed in with a TOTP code |
| Trigger | The administrator opens the accounts page |
| Related requirements | FR-39, FR-40, FR-41, NFR-33 to NFR-37 |

Main success scenario:

1. The administrator creates a researcher account with a name and an email address.
2. The system sends a single-use link, valid for 30 minutes, for the researcher to set a password.
3. The researcher sets a password, which the system stores as an Argon2id hash.
4. The administrator can edit, lock, unlock or deactivate the account later, send it a new link, or reset its TOTP enrolment (FR-128). A reset is written to the audit log.

Extensions:

- 2a. The link expires: the administrator or the researcher requests a new one.
- 4a. The administrator deactivates an account: its refresh tokens are revoked on every replica. The access token can keep working for up to 15 minutes.
- 1a. Repeated failed logins lock the account temporarily and add a delay.
- 5a. The administrator filters the audit log by day (the Lisbon day) in UC16.

Postconditions: The account exists, is changed or is deactivated, and the change is recorded in the audit log.

### UC15 Oversee all studies

| Field | Content |
|---|---|
| Primary actor | Administrator |
| Goal | See every study on the platform, with its researchers, participants and entries |
| Preconditions | The administrator is signed in with a TOTP code |
| Trigger | The administrator opens the studies overview |
| Related requirements | FR-42, FR-86, NFR-38, NFR-37 |

Main success scenario:

1. The dashboard lists all studies with their researchers, participant counts and entry counts.
2. The administrator opens a study to see its activities, participants and entries.
3. The administrator can read the identity table of a study, and the read is audited.
4. The administrator opens the volunteer pool overview, which shows only counts: members by concelho, how many filled each optional field, and the invitations sent with their outcome for each study (FR-86).

Extensions:

- 3a. The administrator needs a researcher added to a study: the study owner makes the change in UC8.
- 1a. A researcher without the administrator role opens the page: the API refuses the request.
- 4a. A group has fewer than 5 members: the overview does not show it. No row describes an individual member.

Postconditions: None. Reads that touch identities are in the audit log.

### UC16 Consult the audit log

| Field | Content |
|---|---|
| Primary actor | Administrator |
| Goal | Find out who did what and when |
| Preconditions | The administrator is signed in with a TOTP code |
| Trigger | The administrator opens the audit log |
| Related requirements | FR-43, FR-68, NFR-43, NFR-70 |

Main success scenario:

1. The dashboard shows the latest events: logins, exports, issued media URLs, reads of `participant_identity`, changes to studies, erasures and system jobs. It also shows the requests and cancellations of erasures made in the app, with the actor type participant and the participant id only, the automatic erasures, with the actor type system, the batches of pool invitations sent by a researcher, and the actions on study codes: creation, change, switching off and on, regeneration, each entry by a study code (actor type participant, participant id only) and each approval or decline by a researcher.
2. The administrator filters by actor type (user, participant, system), action and date.
3. The administrator opens an event to see its details.

Extensions:

- 3a. An event concerns an erased participant: it shows only the pseudonymous participant id.
- 1a. The log is large: the dashboard shows it page by page.

Postconditions: None. The log is append only, and the administrator cannot change it through the dashboard.

### UC17 Handle data erasure requests

| Field | Content |
|---|---|
| Primary actor | Administrator |
| Goal | Remove one participant's identity and entries from the live system |
| Preconditions | A participant has asked a researcher for erasure. The research team has decided to grant it, because Article 17 of the GDPR has an exception for research when erasure would make the research impossible or seriously impair it |
| Trigger | The researcher passes the request to the administrator |
| Related requirements | FR-44, FR-85, NFR-13, NFR-43, NFR-44 |

Main success scenario:

1. The administrator selects the participant and confirms the erasure with a TOTP code. A TOTP step cannot be used twice (FR-44).
2. The system removes the participant's identity, entries and answers to the study questions from the three database nodes.
3. The system removes every copy of the participant's files from the three copies in object storage.
4. The system writes the erasure to the audit log with the pseudonymous participant id.
5. The administrator tells the participant that backups keep the data for up to 7 days. This is the manual path: it is immediate in the live system, and the data is not kept out of the backups made before it, which clear within 7 days.

Extensions:

- 0a. The participant asked in the app (UC20) instead of asking the team: the request is not handled here. The erasure screen lists it read only, with its dates, and the system erases the data automatically after 7 days (FR-85). The list includes the requests whose file deletion is being retried, is paged with an opaque cursor and shows the completed erasures in time order. The data is already out of the backups, so no backup holds it on that date. The administrator cannot cancel or bring forward it.
- 1a. The research team decides not to grant the request: no erasure takes place and the decision is recorded outside the platform. The platform provides the mechanism, not the policy.
- 2a. A database node is down during the erasure: the erasure is applied to the node when it rejoins, and the administrator checks the result.
- 5a. The participant has entries still in the phone's offline queue: they stay out of reach of the platform until they are sent, a declared limitation.

Postconditions: The identity, entries and files are gone from the live system. The audit log keeps only the participant id. Backups expire within 7 days.

## Related documents

- [Requirements](requirements.md)
- [Personas and scenarios](personas-and-scenarios.md)
- [Architecture](../architecture.md)
- [Security](../security.md)
