/**
 * Public GoTaxation Hub patch notes.
 *
 * Newest first. Each future GoTaxation Hub PR that bumps HAULAGE_PR_NUMBER
 * appends one entry here. The heading is formatVersionLabel(prNumber) —
 * the same ladder as the in-app version label. Summarise only that change.
 * Do not invent older fixes. This log starts at the first entry.
 *
 * Served on the GoTaxation Hub process for localhost and other non-Suite
 * hosts. Not served for APP_PRODUCT=suite, and not on gotaxationsuite.com
 * or gotaxationhub.com.
 */
const fs = require("fs");
const path = require("path");
const { formatVersionLabel } = require("./version");
const { isStandaloneSuite } = require("./suite/product");
const { hostFromRequest: hubHostFromRequest } = require("./driverhub-public-origin");
const { isSuiteOfficialHost } = require("./suite-public-origin");
const { isTaxationHubOfficialHost } = require("./taxationhub-public-origin");

const PAGE_TEMPLATE = path.join(__dirname, "..", "public", "patch-notes-driverhub.html");
const SUPPORT_EMAIL = "support@gotaxationhub.com";
const ENTRIES_PLACEHOLDER = "<!-- PATCH_NOTES_ENTRIES -->";

/**
 * @type {{ prNumber: number, bullets: string[] }[]}
 * Keep the newest PR at the top. prNumber must match that release's
 * HAULAGE_PR_NUMBER when the note is added.
 */
const PATCH_NOTES = [
  {
    prNumber: 313,
    bullets: [
      "Scan with camera asks for an upright 1080p picture when the phone is held portrait, and Use phone camera can take the photo in the phone camera app.",
    ],
  },
  {
    prNumber: 312,
    bullets: [
      "Scan with camera no longer turns the picture sideways, and a small line on the scan screen shows which camera and zoom the phone opened.",
    ],
  },
  {
    prNumber: 311,
    bullets: [
      "Scan with camera uses the main back lens at 1.0× and shows the full 1080p picture upright on a portrait phone.",
    ],
  },
  {
    prNumber: 310,
    bullets: [
      "This release updates the shared app version. GoTaxation Hub scan, BAS and income behaviour is unchanged.",
    ],
  },
  {
    prNumber: 309,
    bullets: [
      "A credit-note Breakdown by type lists the return line once, and a correct -$121.00 total is not flagged for review.",
      "The Pro BAS Q3 starter labels last quarter’s figures as last quarter and does not tell you to copy them into the Q3 worksheet.",
      "After income is saved, the Income page and Dashboard refresh without a reload.",
      "Receipt lines from a supplier who is not GST registered are not labelled inc-GST.",
    ],
  },
  {
    prNumber: 307,
    bullets: [
      "Receipt and payslip uploads keep the same 25 MB limit, including a file that is exactly 25 MB.",
      "A Hub restart that already uses the persistent data folder leaves profiles in place and does not copy that folder onto itself.",
    ],
  },
  {
    prNumber: 306,
    bullets: [
      "EOFY, the lodgement brief and the taxpayer briefing apply the Medicare levy low-income threshold, so taxable income under that amount shows a $0 levy.",
      "Travel allowance days count every day in the financial year, including leap years (FY 2026–27 is 365 days).",
      "The Review needed banner and unlinked-photo notice refresh after the first save, and the photo notice stays visible while a scan is in preview.",
      "Deleting a ledger row asks for confirmation and the list updates without a reload.",
      "A faded toll statement keeps its trip lines when they can be read, and a weak description falls back to the vendor and statement period.",
      "Invoice line items keep the printed GST basis and label each line as ex-GST or inc-GST.",
      "Owner-drivers and ABN holders see truck repairs, tyres and tolls on the business schedule. Employee drivers keep the D labels.",
      "A credit note description no longer includes CREDIT TOTAL.",
      "Pro: BAS quarter starter shows last quarter’s BAS summary, lodge-by date, carried-forward scans, a new-quarter checklist and reminders before the lodge-by date.",
    ],
  },
  {
    prNumber: 302,
    bullets: [
      "Edit details first on an expense scan no longer freezes the tab.",
      "Finish approval shows diesel litres and on-road use when a recovered scan is changed to Truck fuel.",
      "A faded receipt leaves GST registration unknown instead of marking the supplier as not registered.",
      "The Review needed banner and the receipt gallery refresh after a save, including Finish approval.",
      "A credit note keeps the purchase line and does not treat the credit total as an extra item.",
      "An income PDF that already has a total does not flash that the total was not read.",
      "Overnight meal receipts on different dates each count as a travel day on the taxpayer briefing.",
      "Pro: Fuel Docket Rebuilder lets you type servo, date, litres, road use, total and GST on a faded diesel docket, with a price-per-litre check.",
    ],
  },
  {
    prNumber: 301,
    bullets: [
      "Profile → Plan can start Pro+ at $9/month or $89.99/year, on the website and in the iPhone and Android apps.",
      "A Pro+ lock now offers Pro+ instead of stopping at Pro.",
    ],
  },
  {
    prNumber: 300,
    bullets: [
      "The iPhone app can start, restore and manage Pro with Apple in-app purchase. Stripe stays on the website.",
      "The Android app can start, restore and manage Pro with Google Play Billing. Stripe checkout stays blocked in the store shell.",
    ],
  },
  {
    prNumber: 299,
    bullets: [
      "This release does not change GoTaxation Hub scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 298,
    bullets: [
      "EOFY, the lodgement brief and the taxpayer briefing use the same ATO label for each expense category, including owner-driver motor vehicle vs all other expenses.",
      "A hotel receipt over the dashboard accommodation cap is flagged, and a dashboard with expenses but no income no longer shows $0 taxable or 100% spend.",
      "The expense photo gallery keeps All weeks while you scan, and gallery counts refresh after a delete.",
      "Changing a category on Edit details updates the approve card. The first Delete on Income works after switching tabs.",
      "The Pro toll deduplicator counts the same trips as the approve card, and the BAS worksheet reloads fresh figures after a save.",
      "Hub pages compress and versioned scripts cache; HTML and account data stay uncached.",
      "Pro: Faded-Receipt Rescan Coach gives retake tips, a 1080p retake, and a total/GST crop that merges into the pending receipt. Approve is never automatic.",
    ],
  },
  {
    prNumber: 296,
    bullets: [
      "This release does not change GoTaxation Hub scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 295,
    bullets: [
      "EOFY and the lodgement brief map each expense category to its ATO return label, using the same names as the Expenses page.",
      "A toll statement no longer uses a calendar year as the receipt number, and a faded multi-line toll photo prefers the labelled total or the sum of trips.",
      "Approve error messages clear when you edit the scan. Expense receipt photos open on All weeks so older slips stay visible.",
      "Pro: Heavy-Vehicle Toll & Road-Charge Deduplicator parses statement trips and flags a matching standalone receipt or overlapping statement before BAS / EOFY. Flags are never deleted automatically.",
    ],
  },
  {
    prNumber: 294,
    bullets: [
      "This release does not change GoTaxation Hub scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 293,
    bullets: [
      "Pro: Pre-Lodgement Receipt Audit includes a Fuel Tax Credit Quarter-Close Check that matches each diesel receipt in the selected BAS quarter to the ATO rate table, litres × unit price, and missing litres or road-use.",
      "Officeworks and other stationery scans now show the same “Stationery, logbook & work diary” category on the approval preview, saved ledger and EOFY report.",
    ],
  },
  {
    prNumber: 292,
    bullets: [
      "Income invoice PDFs list each billed line, and a PDF that already has a total does not flash “total not read”.",
      "A receipt that says “Not registered for GST” is treated as not GST-registered.",
      "A scan warns when the line items do not add up to the receipt total.",
    ],
  },
  {
    prNumber: 290,
    bullets: [
      "This release does not change GoTaxation Hub scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 289,
    bullets: [
      "Pro: Pre-Lodgement Receipt Audit includes a Fuel Tax Credit (BAS 7D) Check that flags diesel rows missing litres or on-road / off-road use.",
      "Flagged diesel rows lower the readiness score and jump to Edit so litres and road-use can be added before the accountant pack.",
    ],
  },
  {
    prNumber: 288,
    bullets: [
      "Yes — approve & save stores the receipt on the first press, including a second scan without reloading.",
      "Diesel litres and on-road use stay on the saved expense so BAS 7D is $85.20 for 400 L, including Finish approval.",
      "A faded toll statement keeps the statement total, and a scan whose total or GST does not match asks you to check those amounts before Approve.",
    ],
  },
  {
    prNumber: 285,
    bullets: [
      "The iPhone app stays inside GoTaxation Hub instead of opening Safari.",
      "The Taxation Hub header sits below the iPhone status bar and notch.",
    ],
  },
  {
    prNumber: 282,
    bullets: [
      "Scan with camera opens at 1.0× zoom and shows the full 1080p picture, with a zoom control when the phone allows it.",
      "Receipt, Long receipt and A4 frames line up with the reader so a till slip, a long docket or a full invoice page is cropped and read for that shape.",
    ],
  },
  {
    prNumber: 281,
    bullets: [
      "This release does not change GoTaxation Hub scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 280,
    bullets: [
      "Pro: EOFY Report includes a Pre-Lodgement Receipt Audit that flags claims over $300 without a stored receipt, scan mismatches, and possible duplicate expenses.",
      "The audit is read-only, scores each row, and jumps to Edit so you can fix a flagged expense before the accountant pack.",
    ],
  },
  {
    prNumber: 279,
    bullets: [
      "Yes — approve & save now stores the receipt on the first press.",
      "Parts and repair invoices keep GST-inclusive line amounts, and a toll statement keeps Pty Ltd, the payment method and the real receipt number.",
      "A faded photo tells you it is still reading instead of sitting on a silent spinner.",
    ],
  },
  {
    prNumber: 278,
    bullets: [
      "Scan with camera stays at 1080p, including the shutter, so a phone receipt stays sharp.",
      "A dim or shadowed till slip is contrast-lifted before the reader runs, and a blurry photo no longer retries OCR until the scan times out.",
    ],
  },
  {
    prNumber: 277,
    bullets: [
      "Approving a scanned expense refreshes the Expenses list and totals without a page reload.",
      "Officeworks and stationery credit notes keep stationery wording unless the docket mentions a logbook, work diary or EWD, and credit-note line items are read.",
      "Pro: diesel receipts warn on the approve card when total ÷ litres is outside a realistic pump-price band, before BAS 7D is saved.",
      "Pro: a receipt saved outside the week you are viewing offers Jump to receipt week.",
    ],
  },
  {
    prNumber: 276,
    bullets: [
      "This release does not change GoTaxation Hub scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 275,
    bullets: [
      "Old GoDriver Hub and haulage-finance.onrender.com addresses can 302 to gotaxationhub.com when LEGACY_HUB_REDIRECT is enabled on the legacy Render service.",
      "Health checks, API backups, and login on that host stay reachable so a final backup can still be pulled.",
    ],
  },
  {
    prNumber: 274,
    bullets: [
      "GoTaxation Hub support and contact pages now use support@gotaxationhub.com.",
      "The in-app Support tab, companion handoff, and public Hub privacy, terms, and support pages list that inbox.",
      "Public Hub pages and leftover support links now point at gotaxationhub.com.",
    ],
  },
  {
    prNumber: 273,
    bullets: [
      "gotaxationhub.com now opens the signed-in GoTaxation Hub app at /haulage/.",
      "Open GoTaxation Hub on the public site stays on gotaxationhub.com.",
      "Existing installed copies keep opening the signed-in app.",
    ],
  },
  {
    prNumber: 272,
    bullets: [
      "The gotaxationhub.com website now presents GoTaxation Hub as The Driver's Tax App.",
      "Landing, support, privacy and terms pages use the navy and amber outline-truck branding.",
    ],
  },
  {
    prNumber: 271,
    bullets: [
      "The GoTaxation Hub Android and iPhone apps use the amber outline-truck icon on deep navy.",
      "Home-screen and store icons match that mark, including round and adaptive Android icons.",
    ],
  },
  {
    prNumber: 270,
    bullets: [
      "The login, website and mobile app now show GoTaxation Hub.",
      "Taxation Hub stays the signed-in tax product. Existing logins, links and records stay in place.",
      "Support still uses support@gotaxationhub.com.",
    ],
  },
  {
    prNumber: 269,
    bullets: [
      "After GoTaxation Hub login, Taxation Hub opens as the signed-in product.",
      "Old fuel-planning bookmarks go to Taxation Hub, and fuel-planning help is gone from the GoTaxation Hub website.",
      "Fuel receipts, litres and fuel tax credits stay on Taxation Hub expenses.",
    ],
  },
  {
    prNumber: 268,
    bullets: [
      "Medium-fade mixed-GST receipts keep the shop, date, total, GST and line items.",
      "Heavy or near-illegible photos leave a garbage vendor or guessed date blank, and unleaded is not filed as diesel.",
      "A handwritten docket reads the 8 November date and drops garbled line descriptions.",
    ],
  },
  {
    prNumber: 267,
    bullets: [
      "Approving a scanned receipt in Go Taxation Suite saves it to the ledger, clears Needs approval, and shows an error if the save is rejected.",
      "Suite Income and Expenses lists refresh after save, edit, Approve and delete, including when an older records response arrives late.",
      "Rapid back-to-back Suite ledger deletes stay locked per row so none of the remaining lines disappear.",
    ],
  },
  {
    prNumber: 266,
    bullets: [
      "Suite scans keep every receipt line on the saved expense, including Safety boots.",
      "Clear Suite receipts fill the invoice number and printed payment method, and a supplier who is not GST registered is labelled Invoice.",
      "An owner-driver income invoice puts the billed client in Payer, not the business that issued it.",
    ],
  },
  {
    prNumber: 265,
    bullets: [
      "Expenses and Income lists refresh as soon as a save, edit or delete succeeds, without a page reload.",
      "Deleting several ledger rows quickly locks each Delete button and applies the removals in order so none are dropped.",
    ],
  },
  {
    prNumber: 264,
    bullets: [
      "Fuel approve cards keep the litre line and drop a second FUEL (on-road) total.",
      "Workshop invoice lines show the job, without the quantity and unit price copied into the description.",
      "Roadhouse and diner meals suggest Overnight travel meals.",
      "Clear receipts fill the receipt or invoice number, including a hotel folio.",
      "A credit note breakdown stays negative, and a supplier who is not GST registered is labelled Invoice.",
    ],
  },
  {
    prNumber: 263,
    bullets: [
      "Approve stays off until a missing receipt date is entered, and a GST figure that does not match the total is flagged.",
      "A faded diesel docket that invents a wild total asks for a retake instead of a silent save.",
      "Owner-driver invoices keep the payer and drop a trailing quantity from the description.",
      "Fuel dockets list the grade, litres and pump price instead of a generic FUEL line.",
    ],
  },
  {
    prNumber: 262,
    bullets: [
      "The EOFY checklist treats recorded business invoices as sales, and BAS quarters refresh without a reload.",
      "Expense category names match on the ledger, EOFY report and forecast.",
      "A hotel folio keeps the room line, a workshop invoice date follows the due date, and a fuel total is checked against litres.",
    ],
  },
  {
    prNumber: 258,
    bullets: [
      "GoTaxation Hub on iPhone opens your records, scans a receipt or payslip, and can unlock with Face ID.",
      "Optional reminders are for BAS and tax dates only. They do not include your figures or receipt photos.",
    ],
  },
  {
    prNumber: 257,
    bullets: [
      "A parking total follows the GST. A one-digit slip on the total line is not saved, and “GST included” is not listed as a purchase.",
      "A hardware total is not replaced by the GST when the purchases add up to eleven times that GST. The same item is not listed twice.",
      "A receipt dated 11/11/2026 stays 11 November when one read of the photo drops the first 1.",
    ],
  },
  {
    prNumber: 256,
    bullets: [
      "A faded phone photo still fills the shop, the total and the GST when those figures are on the slip.",
      "The total is the one that matches the GST. The receipt number is not taken from the ABN.",
      "A missing shop name or date on a readable photo is read from the top of the original picture.",
    ],
  },
  {
    prNumber: 255,
    bullets: [
      "A sideways phone photo is turned upright once, so the receipt is not read upside down.",
      "A photo that is too blurry or faded to read asks for a retake. A nonsense shop name is left blank.",
    ],
  },
  {
    prNumber: 254,
    bullets: [
      "A phone photo stored on its side is turned upright before it is read, including an HEIC photo.",
      "When the date is not on the receipt, it is left blank for you to enter. Today's date is not saved in its place.",
      "GST is not used as the total. A photo that is too blurry or faded asks for a retake instead of a guessed amount.",
    ],
  },
  {
    prNumber: 253,
    bullets: [
      "A tax invoice keeps the invoice date. The due date is not saved in its place.",
      "An ABN on the line under the ABN label is read, including when the first look at the photo misses it.",
    ],
  },
  {
    prNumber: 252,
    bullets: [
      "GST on a fully taxable receipt follows one-eleventh of the total when a single digit was misread.",
      "An ABN printed on the line under the ABN label is kept, including when one scan leaves it blank.",
      "The date on a tax invoice is the invoice date. The due date is not used instead.",
      "Business insurance shows as Business insurance in Go Taxation Suite.",
    ],
  },
  {
    prNumber: 251,
    bullets: [
      "A receipt that already has a total no longer says the total was not read.",
      "Diesel fuel-tax credit litres are filled in only for diesel. Unleaded petrol stays a fuel purchase without a BAS 7D amount.",
      "Parts, tyres and workshop invoices use the supplier and the invoice date. Timber and screws are supplies, not tools.",
    ],
  },
  {
    prNumber: 250,
    bullets: [
      "Approving, saving, discarding or deleting an expense or income updates the ledger, the approval card and the totals straight away.",
      "Deleting an entry twice, or several in a row, no longer shows “Entry already deleted”.",
      "Switching BAS quarters shows that quarter’s worksheet.",
      "Forecast opens for Pro and the primary mod. A free account is not sent a failed forecast request.",
      "A photo the scanner cannot read finishes sooner.",
      "Uploading an income PDF no longer downloads a file on its own.",
    ],
  },
  {
    prNumber: 249,
    bullets: [
      "A fuel photo on a dark desk is straightened and cropped to the white receipt, so the servo, date, total and GST can be read.",
      "The business on a tax invoice is the name at the top. A heading fragment or a note at the bottom is not used as the business.",
    ],
  },
  {
    prNumber: 248,
    bullets: [
      "A skewed fuel photo is straightened so the servo, date, litres, total and GST can be read.",
      "An owner-driver tax invoice saved as a picture is read from a sharper page, including the business, ABN, invoice number and GST.",
    ],
  },
  {
    prNumber: 247,
    bullets: [
      "A tilted phone photo is straightened before it is read.",
      "Parking and tolls use one category name on the scan, the ledger and the EOFY report.",
      "The receipt date stays on the Australian day printed on the docket, including a credit note saved as a negative amount.",
    ],
  },
  {
    prNumber: 246,
    bullets: [
      "Approving a receipt from the gallery keeps GST of $0.00 when the supplier is not GST registered, so BAS 1B does not add GST that was not charged.",
    ],
  },
  {
    prNumber: 245,
    bullets: [
      "Each receipt keeps the GST printed on it, including $0.00 and a credit note.",
      "BAS 1B adds that stored GST. BAS G1 is the GST-inclusive sales total.",
      "A credit note is saved as a negative amount, so it reduces purchases, GST credits and deductions.",
      "Forecast and the EOFY report use the same deduction wording. An open scan is not counted until you approve it.",
    ],
  },
  {
    prNumber: 243,
    bullets: [
      "A slow PDF upload saves the file and finishes reading in the background.",
      "If the server is busy, an owner-driver is told to check Needs approval before uploading again.",
    ],
  },
  {
    prNumber: 242,
    bullets: [
      "Faded fuel receipts use litres times the pump price when the printed total does not agree.",
      "A wrong small total is left blank for an owner-driver to check, instead of being saved.",
      "Parking is its own category. A grocery docket is not filed as fuel.",
    ],
  },
  {
    prNumber: 241,
    bullets: [
      "The receipt camera still is a full-size photo. The live preview stays smooth.",
      "A daytime coffee is filed as lunch for an owner-driver, and a noisy shop name is left blank for review.",
    ],
  },
  {
    prNumber: 240,
    bullets: [
      "The receipt camera preview is smooth again. A4 and long receipts still use the amber frame.",
      "The photo is taken from that frame and kept sharp enough for an owner-driver receipt.",
    ],
  },
  {
    prNumber: 239,
    bullets: [
      "An owner-driver tax invoice shows the business name, not the invoice number.",
      "A diesel receipt uses the dollar total, not a blank read, and a faded photo is scanned with stronger contrast.",
    ],
  },
  {
    prNumber: 238,
    bullets: [
      "An owner-driver tax invoice shows the business that issued it, the customer it was billed to, and the invoice number.",
      "GST registered is ticked only when the document charges GST. Fuel litres stay off the receipt total.",
    ],
  },
  {
    prNumber: 237,
    bullets: [
      "A scanned invoice opens as a tax invoice for owner-driver income, with the ABN and the business that issued it.",
      "GST, litres and the receipt number follow the printed figures. A suburb line is not used as the shop name.",
    ],
  },
  {
    prNumber: 236,
    bullets: [
      "A scanned invoice opens as owner-driver income, with the document kind and ABN filled in.",
      "GST cannot be larger than the receipt total, and a card number is not treated as GST.",
    ],
  },
  {
    prNumber: 235,
    bullets: [
      "A scanned invoice is saved as owner-driver income, with the ABN, the GST on the GST line, and the business name.",
      "A faded photo that cannot be read is left blank for you to check, instead of filling in a nonsense vendor.",
    ],
  },
  {
    prNumber: 234,
    bullets: [
      "iPhone HEIC photos are converted on the server when the phone cannot do it.",
      "A faded receipt is read again with a stronger local scan. Tax invoices use the invoice date, the GST dollars and the ex-GST amount.",
    ],
  },
  {
    prNumber: 233,
    bullets: [
      "Every update is checked by scanning a real receipt photo before it can ship. An empty read cannot pass that check.",
      "A blank photo is reported as a failed read, not as a receipt with no compliance flags.",
    ],
  },
  {
    prNumber: 232,
    bullets: [
      "A receipt photo is read on the server even when no cloud vision key is set. A failed read is an error, not a 'no compliance flags' message.",
      "iPhone HEIC photos convert on the server. A tax invoice keeps its invoice date, ABN, GST and invoice number, and the amount that counts is ex-GST.",
      "An expense keeps the date you or the receipt set. The EOFY briefing updates after you delete entries. Owner-driver invoice income counts toward the GST tracker.",
    ],
  },
  {
    prNumber: 231,
    bullets: [
      "A receipt the scanner cannot read says to try again or enter it manually. It no longer fills in a sample roadhouse.",
      "Phone photos keep their orientation and more detail. Diesel litres, the ABN and the date are taken from what is printed.",
      "A slow or failed scan is logged without the photo, and you can retry if the server is waking up.",
    ],
  },
  {
    prNumber: 230,
    bullets: [
      "The expense approve card shows the ABN, the GST and, for diesel, the litres and on-road or off-road choice that BAS 7D uses.",
      "The income page scans invoices into Income, with an ABN field. EOFY updates after you approve income. A new photo is not marked missing from the ledger.",
      "Owner-driver lodgement and the EOFY PDF use business wording. The salary target reads as an income target. Payslip and allowance bank lines start unticked.",
    ],
  },
  {
    prNumber: 229,
    bullets: [
      "The EOFY PDF uses GoTaxation Hub category names and a haulage-eofy file name. Fuel tax credit is calculated only after litres and on-road or off-road use are entered.",
      "The salary target and forecast year-to-date salary count salary and wages. Business income is shown separately. The GST tracker uses business income excluding GST, with thousands separators.",
      "The lodgement title follows the income on file when owner-driver or business income is present. Travel allowance days name meal receipts and CSV allowance rows, not only payslips.",
      "Deleting a ledger row removes the row and its photo. Delete photo only removes the file. Receipt scans show the allowance in words, and ABNs on receipts and invoices are filled in.",
    ],
  },
  {
    prNumber: 228,
    bullets: [
      "The primary mod user list loads only after that panel is opened. Other people's names and emails are not placed on the page before then.",
      "An owner-driver invoice no longer shows expected super or a daily allowance, and GST is left out of taxable income when the invoice charges it.",
    ],
  },
  {
    prNumber: 227,
    bullets: [
      "A possible duplicate asks once whether to save anyway. Photos that are not on the ledger no longer block the save.",
      "Deleting a ledger row also removes its photo. Approving a receipt stays on Expenses and updates the saved count.",
      "Diesel receipts ask for litres and on-road or off-road use, and the fuel tax credit is BAS label 7D.",
      "Owner-driver invoices are not flagged for super or PAYG. Tolls sit under work-related travel. Overnight meals show the TD 2026/4 allowance. A GST $75,000 tracker counts business income.",
    ],
  },
  {
    prNumber: 226,
    bullets: [
      "Approving an invoice finishes, or shows an error, instead of freezing on Saving remittance.",
      "Saved expenses stay on the Expenses list, and the saved count updates with them.",
      "BAS G1 and 1A leave out salary, wages and allowances.",
    ],
  },
  {
    prNumber: 225,
    bullets: [
      "Forecast and the EOFY report name income and deductions with the individual tax return labels, including travel meals as work-related travel.",
    ],
  },
  {
    prNumber: 224,
    bullets: [
      "Scanning a receipt or invoice sends the photo again. A failed scan on the live site no longer says to start a local server.",
    ],
  },
  {
    prNumber: 223,
    bullets: [
      "Tax invoices use the bill-to party, the issue date and the GST dollar amount, and ask for an income type before they join the ledger.",
      "Truck fuel, repairs, tyres, tolls and overnight meals stay on the Hub menus. Suite car-fuel labels no longer appear there.",
      "A daily backup stays on the server. Opening Profile no longer downloads the archive to this browser.",
      "The login screen and the app show the same version.",
    ],
  },
  {
    prNumber: 222,
    bullets: [
      "Saving a profile shows green text under each field once that choice is active.",
    ],
  },
  {
    prNumber: 221,
    bullets: [
      "Profile expected income shows on the dashboard and Forecast as how close this year is to that total. Changing employer, driver type or expected income updates that figure straight away.",
      "Profile introduces you by name as you type, including your employer, licence and work vehicle.",
      "EOFY report, allowance caps and Forecast pick up the name, driver type, employer and salary as soon as the profile saves.",
    ],
  },
  {
    prNumber: 220,
    bullets: [
      "Add receipt puts the photo in Expense receipt photos and Income document photos straight away. A restart is no longer needed to see that it saved.",
    ],
  },
  {
    prNumber: 219,
    bullets: [
      "The live scan picture focuses on the receipt inside the amber frame, and a tap on the slip refocuses it.",
    ],
  },
  {
    prNumber: 218,
    bullets: [
      "The camera picture on screen uses the phone's full preview, so a receipt stays sharp.",
      "Autofocus stays with the camera. A guessed focus distance is no longer applied.",
    ],
  },
  {
    prNumber: 217,
    bullets: [
      "A close receipt still gets a focus attempt when the phone does not report focus, and the saved photo uses the camera's own pixels.",
    ],
  },
  {
    prNumber: 216,
    bullets: [
      "The camera focuses on the page inside the amber frame instead of jumping to the largest sensor size.",
      "Tap the page if it looks soft. The shutter waits for that focus before the photo is taken.",
    ],
  },
  {
    prNumber: 215,
    bullets: [
      "An open app loads a new version on its own while you are using it.",
      "Delete removes a receipt photo or PDF even when the file is already missing. The ledger amount stays.",
      "An upload that does not store the photo or PDF does not leave an empty card.",
      "Uploading a receipt or payslip that matches a saved entry on the same day and amount asks before it is added again.",
    ],
  },
  {
    prNumber: 214,
    bullets: [
      "Saving a receipt keeps the photo on the disk. A scan no longer drops the file after the amount is stored.",
    ],
  },
  {
    prNumber: 213,
    bullets: [
      "Scan with camera no longer closes by itself and says camera permission is blocked while access is still a prompt, or before the phone has asked.",
      "If camera access was refused, the message explains how to turn Camera on in settings. Upload file is still available.",
    ],
  },
  {
    prNumber: 212,
    bullets: [
      "Receipt photos are copied onto the saved disk before a new version removes the temporary folder.",
      "A photo that was already removed, and is not in a backup, still needs to be uploaded again.",
    ],
  },
  {
    prNumber: 211,
    bullets: [
      "Invoice and receipt photos stay saved when a new version is published.",
      "If a photo went missing after an update and a backup still has it, that file is put back.",
    ],
  },
  {
    prNumber: 208,
    bullets: [
      "Published this public GoTaxation Hub patch notes page at /patch-notes.",
      "Each note uses the same version label the app shows (Version .N, then 1.00, 1.01, and so on).",
      "The page lists support@gotaxationhub.com and the existing GoTaxation Hub contact form, which posts to the current support inbox.",
      "The GoTaxation Hub website overview links here. This is the first public entry — earlier releases are not listed.",
    ],
  },
];

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function publishedNotes() {
  const seen = new Set();
  const notes = PATCH_NOTES.map((entry) => {
    const prNumber = Math.floor(Number(entry && entry.prNumber));
    if (!Number.isFinite(prNumber) || prNumber <= 0) {
      throw new Error("Patch note prNumber must be a positive integer");
    }
    if (seen.has(prNumber)) {
      throw new Error(`Duplicate patch note for PR ${prNumber}`);
    }
    seen.add(prNumber);
    const bullets = (Array.isArray(entry.bullets) ? entry.bullets : [])
      .map((line) => String(line || "").trim())
      .filter(Boolean);
    if (!bullets.length) {
      throw new Error(`Patch note ${prNumber} needs at least one bullet`);
    }
    return {
      prNumber,
      label: formatVersionLabel(prNumber),
      bullets,
    };
  });
  notes.sort((a, b) => b.prNumber - a.prNumber);
  return notes;
}

function shouldServeDriverHubPatchNotes(req) {
  if (isStandaloneSuite()) return false;
  const host = hubHostFromRequest(req);
  if (isSuiteOfficialHost(host)) return false;
  if (isTaxationHubOfficialHost(host)) return false;
  return true;
}

function renderEntries(notes) {
  const oldest = notes[notes.length - 1];
  const start = `<p class="patch-log-start">This public log starts at ${escapeHtml(oldest.label)}. Earlier GoTaxation Hub releases are not listed.</p>`;
  const articles = notes
    .map((note) => {
      const items = note.bullets.map((line) => `<li>${escapeHtml(line)}</li>`).join("\n");
      return `<article class="patch-note">
          <h2>${escapeHtml(note.label)}</h2>
          <ul>
            ${items}
          </ul>
        </article>`;
    })
    .join("\n");
  return `${start}\n${articles}`;
}

function renderPage() {
  const notes = publishedNotes();
  const template = fs.readFileSync(PAGE_TEMPLATE, "utf8");
  if (!template.includes(ENTRIES_PLACEHOLDER)) {
    throw new Error("GoTaxation Hub patch notes template is missing PATCH_NOTES_ENTRIES");
  }
  return template.replace(ENTRIES_PLACEHOLDER, renderEntries(notes));
}

module.exports = {
  SUPPORT_EMAIL,
  PATCH_NOTES,
  publishedNotes,
  shouldServeDriverHubPatchNotes,
  renderPage,
};
