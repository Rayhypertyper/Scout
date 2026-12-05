# Browser application helper

The unpacked extension in `extension/` assists with application forms using the
applicant's own saved Scout profile, documents, and reviewed answers. Personal
fields, voluntary disclosures, and employer-specific answer drafts start empty.
The published source contains no applicant identity or preselected demographic,
salary, work-authorization, or sponsorship answers.

## Setup and storage

Build and start the local Scout dashboard, then load `extension/` as an unpacked
extension in a compatible browser. Open the extension and use Set up to connect
it to the dashboard. Keep real profiles, answer exports, documents, screenshots,
and application records in ignored local storage. Browser extension storage and
account-backed profile records are private runtime data.

Enter profile details yourself or load your saved Scout profile. Preferred names
stay separate from legal names. Website lists, education, experience, languages,
and skills retain your supplied values and deliberate blanks. The production
popup does not load synthetic test data. Existing saved answers remain editable;
removing shipped starter values does not erase your saved profile.

Account sync stores role descriptions up to 5,000 characters, and needs a
different name on each saved language row. Sync names the row to fix. Connecting an
untouched popup loads the saved account profile. If a first connection finds
details on both sides that differ, review them and choose Sync again to replace
the account's values with this browser's.

Profile edits save as you type and carry over to future applications. A queued
Scout sync preserves profile edits saved after that sync began, including fields
you intentionally cleared. **Saved locally** confirms browser storage;
**Update profile** also applies those details to the current Workday form.

Voluntary disclosures have no initial selections. Enter only the preferences
you want to disclose and save them explicitly. Blank disables a general
preference. A reviewed exact answer with matching scope can take priority over
a general preference. Binding agreements and consent remain manual.

## Automatic local updates

Reload the extension once after installing version 1.0.51 to enable automatic
updates. While the browser is running, the unpacked helper checks its local
application scripts, styles, pages, and manifest about once a minute, even when
the popup is closed. Changes need to match on two checks at least five seconds
apart before the helper reloads. Typical updates take one to two minutes;
browser sleep or delayed alarms can take longer. A version bump is not required
for edits to indexed application files.

Reloading waits while a helper popup or document preview is open, a Workday
session is active or paused, or a submission watch is active. Close the popup
and previews and stop the Workday session to allow a waiting update to apply.
Expired unpaused sessions and watches no longer delay the update. Saved profiles,
answers, and documents remain in local storage. Existing application tabs are
not refreshed automatically; refresh them when ready to load the new content
scripts.

The checker only reads the installed extension folder. It does not download
releases or pull changes from GitHub, and it does not require the Scout dashboard
to be running. Store-installed copies use the browser's normal update system.
When adding or removing a top-level application file, update
`extension/auto-update-assets.json` with it. Vendor-only updates should also bump
the manifest version. Missing files or invalid JSON postpone the reload until
the files are readable again.

## Filling and review

For Greenhouse, Lever, Ashby, and BambooHR, choose Check page, review the report, then
choose Fill blank fields. Existing meaningful values remain protected. The
helper uses visible labels, field metadata, and exact saved answers. Unsupported
pages and embedded application frames require manual review.

On BambooHR, click **Apply for This Job** to open the application on the same
page, then open Scout and choose **Check page** and **Fill blank fields**.
The helper supports Fabric country/province/state and screening menus, standard
profile fields, grouped Yes/No questions, saved written answers, and labeled
résumé/cover-letter uploads. Dropdowns require one exact visible choice and a
verified selection. Existing selections and attachments remain protected.
Highest education obtained, availability, and pay require your explicit saved
answers; a degree in progress does not establish an obtained qualification.
CAPTCHA, consent, and final submission remain manual.

Ashby forms support their question labels, grouped checkboxes and radios,
Yes/No buttons, and labeled resume or cover-letter uploads even without an HTML
form element. School and location searches select a unique matching visible
catalog result; unmatched searches stay blank. Education rows use saved school,
degree, field of study, and supplied month/year precision, adding missing rows
without removing existing ones. Existing answers and attachments stay protected;
text-message consent and agreements remain manual.

Hosted Greenhouse forms support searchable country, city, school, degree, and
screening dropdowns as well as visible education rows, grouped checkbox
questions, and résumé/cover-letter attachments. Check page reads available
dropdown options for the answer editor. Filling commits only a unique matching
catalog option and verifies the selected label; an unmatched search stays blank
for review. City matching uses your saved city, province/state, and country to
distinguish locations with the same name. Existing selections, searches in
progress, and uploaded documents remain protected.

On a Workday application, opening the popup starts or refreshes a session using
the latest saved profile. Legal first and last names use the saved profile even
when Workday prefills older names from the candidate account or resume, or an
older exact name answer exists. Work experience matches saved jobs to Workday
rows by employer, role, and dates before applying each matched job's saved
details together. Newly added jobs use empty rows; ambiguous matches stay for
review. Row-number answers cannot override a matched saved job. Update profile
can replace unrelated jobs and clears their leftover optional details and dates
when those fields are blank in the saved record. Other populated profile fields
require Update profile. Update profile first saves the fields you changed by hand
on the Workday page during the session into your profile, then applies the profile,
so those edits are kept rather than overwritten. This covers legal and preferred
names, email, phone, address, website and social links, work experience (title,
company, location, role description, dates, current job), education (school,
field of study, GPA, dates), languages, and websites; a row you added on Workday
becomes a new saved entry. A field you also changed in the popup since opening it
keeps the popup's value. Degree, skills, and dropdown preferences are not read
back. Pause filling stops automatic changes; Resume filling
continues the session. Trusted changes made on the application remain protected. Sessions
stay bound to one tab, job, and account, and expire after 30 minutes unless renewed.
Filling continues when the popup closes or another tab is active. Short autofill
waits use the extension worker in hidden tabs, including resume upload and entry
assistance, so page timer throttling does not stall progress.
Chrome sends no focus or blur events to a page that is not focused (another tab
active, the popup open, or another window in front), so Scout replays them there;
Workday commits dates and opens catalog searches from those events. A date that
still shows a Workday error after entry is re-committed once, then reported.

Residence, referral source, and gender come from applicant-supplied data. Country
scope comes from the job's URL or explicit visible location evidence, separate
from the applicant's residence. Language locale does not establish eligibility
or citizenship. Unknown work authorization, sponsorship, salary, and demographic
answers remain manual until supplied. The generic employer-history handling is
separate from these personal preferences; review every selected answer. Workday
dropdowns on both primary and secondary questionnaire pages use matching reviewed
answers; unanswered questions remain available for review.

Searchable referral controls submit the saved label with Enter, wait for remote
choices, click the selectable leaf, and verify the selected chip. Chips beside
the inner search box are read from the enclosing widget. Identical terminal
radio rows with the same referral label represent one selectable answer;
multiple saved answers are left for review when the catalog allows only one.
A saved `LinkedIn` referral preference selects an exact LinkedIn label first,
then the closest visible label by edit distance after normalizing case, spacing,
and punctuation. Other referral preferences retain exact matching. A blank
referral preference never supplies an invented source.

Repeatable work and website sections use the saved counts and row identities.
Websites 1, 2, 3 on Workday follow the saved website list in its order, even
when Workday filled them from the resume in another order. Other addresses
already on the application move after the saved ones, repeated addresses are
removed, and a website row you edit directly in Workday keeps its place.
Adding work experience in the Scout profile editor updates the panel count to
include the new entry. Removing a selected entry reduces the count; lowering
the count yourself keeps the remaining saved history available. Saved work
descriptions retain their paragraph breaks and bullet lines in Workday.
Active sessions also apply saved experience to unmatched rows restored from an
older resume, so opening My Experience does not require another Update profile
click. Existing job matches take priority; ambiguous jobs at the same employer
and rows edited directly in Workday remain protected during automatic filling.
Update profile saves your direct edits to work history first, then restores
authority to the saved work history, including on later visits to My Experience. New edits made directly in Workday remain protected.
Catalog controls require a verified visible choice. Dates preserve supplied
precision without inventing a month or day. Skills can be enabled or disabled
with Add skills. Existing chips and unavailable choices remain available for
review. Completed skill searches are remembered during the application session,
including catalog labels that differ from the saved skill and unavailable
skills, so later form changes do not repeat them. Update profile retries
unavailable skills. Education fields follow mounted Workday rows after picker
updates. For each visible education row, Scout chooses the first degree option
containing undergraduate or bachelor; if none is available, it leaves the
existing selection for review. Later manual choices stay protected during
ordinary filling. Language
ratings, including Spoken, Written, and combined pickers such as Reading /
Speaking / Writing, use an option labeled Fluent when one
is available, or the last selectable option otherwise. Field of study supports
both catalog searches and dropdown pickers. Scout searches the
saved field of study, presses Enter, and chooses the exact result, else the
closest one: every subject word with the fewest extra words, then a result
sharing the leading word. If the full phrase finds nothing it searches the
leading word ("Computer"). A blank field of study is read from the saved
degree, and a degree line saved as the school ("Bachelor of Computer Science,
Co-op") is used as the degree without replacing the school Workday parsed from
the resume. Any education row still without a field of study, including rows
Workday created from the resume, gets Computer Science. Scout closes a Degree
menu it opened by choosing the selected option, so it cannot block that search. The popup's **Edit GPA & field of study** shortcut opens Education;
both fields save as you type. **Update profile** applies the saved GPA and can
replace a field-of-study selection when Workday exposes single-choice results.

Stored resumes and cover letters can attach only to supported upload controls.
After saving a document, choose **Preview resume** or **Preview cover letter** in
the extension's Documents section. A separate extension tab displays PDFs with
their original layout, page navigation, zoom, and a readable page-text option.
PDF rendering uses a bundled local PDF.js worker, fonts, and character maps;
it does not depend on the browser's PDF plugin. DOCX files have a labeled text preview. DOCX layout,
images, headers, and footers are omitted; **Download original** opens the complete
file on your device. Previews read browser storage locally and do not send the
document to an external viewer. Replacing or removing a saved document updates
any open preview.

On Workday's **Autofill with Resume** page, Scout automatically attaches the
saved resume as soon as the upload widget is ready, without opening the extension
popup. An existing upload is preserved. After Workday reports a successful upload
and stays ready for two seconds, Scout clicks **Continue** once. Sign-in, account
creation, and final submission remain manual. The helper does not click Next,
Continue, or Submit after this initial resume-upload gate.

On any Workday page, Scout automatically refreshes when visible text reports
**Something went wrong**, **Error-Page Error**, or a Workday error code such as
`VPS|…`. The error must remain for at least 1.5 seconds. Repeated failures wait
at least 15 seconds between automatic refreshes, including across page reloads.
Filling waits during the error and the existing session can resume after reload.
Ordinary required-field and sign-in validation messages do not trigger a refresh.

Optional written drafting uses the matching public job description and saved
professional profile. It applies only to supported blank professional narrative
fields after checking the current account, job, session, profile, and question.
It does not generate legal attestations, consent, or sensitive personal answers.
Review generated text before submitting.

Education sections that ask only for the first and last year attended take the
year from the saved dates. Saving those Workday edits keeps a saved month when
the year is unchanged. If Save and Continue changes the step while Scout is
filling, the session stays active and fills the new page. Adding or removing
rows in the profile editor keeps your other blank education and language rows.

## Application tracking

Supported submission signals can queue an application for the same connected
account. Manual logging requires an explicit action. Job identities are
independent of Workday step URLs and referral parameters, and duplicate signals
cannot create extra application records. Navigating to a different job clears
prepared context. Private application details stay in runtime storage.

## Verification

Synthetic fixtures under `tests/fixtures/` contain fictional applicant input or
sanitized control structure. Opt-in browser tests require `RUN_BROWSER_E2E=1`.
They do not establish that a loaded extension works on every live employer
site. Allow the automatic reload to finish and refresh application pages after
updating it.
Keep installation-specific observations and live application logs in ignored
local storage. See [publishing privacy](publishing-privacy.md) before sharing.
