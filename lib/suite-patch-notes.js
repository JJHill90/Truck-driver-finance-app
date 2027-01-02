/**
 * Public patch notes for https://gotaxationsuite.com/updates.
 *
 * Newest first. The first entry must use HAULAGE_PR_NUMBER — bump the version
 * and add that release's summary in the same change, before it ships to Render.
 * Bullets are what a driver or taxpayer sees, not commit titles.
 */
const { HAULAGE_PR_NUMBER, formatVersionLabel } = require("./version");

const PATCH_NOTES = [
  {
    prNumber: 313,
    date: "2027-01-02",
    items: [
      "Scan with camera asks for an upright 1080p picture when the phone is held portrait, and Use phone camera can take the photo in the phone camera app.",
    ],
  },
  {
    prNumber: 312,
    date: "2027-01-02",
    items: [
      "Scan with camera no longer turns the picture sideways, and a small line on the scan screen shows which camera and zoom the phone opened.",
    ],
  },
  {
    prNumber: 311,
    date: "2027-01-02",
    items: [
      "Scan with camera uses the main back lens at 1.0× and shows the full 1080p picture upright on a portrait phone.",
    ],
  },
  {
    prNumber: 310,
    date: "2027-01-02",
    items: [
      "After one scan is approved, the next newly scanned card does not show a false Approve did not save error.",
      "Pro+ Instant Asset Sorter uses the same this-year deduction as BAS and EOFY, including the Bunnings tools buy at $116.88, and leaves credit notes out of asset sorting.",
      "Date and vendor corrected on the approve card carry into Edit details.",
      "A credit-note Breakdown by type lists the return once, drops the extra credit-total line, and the ledger description does not repeat OFFICEWORKS.",
    ],
  },
  {
    prNumber: 309,
    date: "2027-01-02",
    items: [
      "This release updates the shared app version. Suite scan, BAS and ledger behaviour is unchanged.",
    ],
  },
  {
    prNumber: 307,
    date: "2027-01-01",
    items: [
      "Receipt, payslip and CSV uploads keep the same size limits, including a file that is exactly at the cap.",
      "A restart that already uses the persistent data folder leaves profiles in place.",
    ],
  },
  {
    prNumber: 306,
    date: "2027-01-01",
    items: [
      "BAS G10 counts a purchase as capital only when a line is over $300 or you marked it capital. A $220 hardware docket whose items are all under $300 stays in G11.",
      "Handwritten lines such as Labour 2 hrs @ $90 use quantity times rate, so the line is $180.",
      "Credit-note approval shows return lines as negative amounts, drops the extra credit-total line, and does not say GST registration is unconfirmed when the box is ticked.",
      "Approving an income invoice refreshes the Review needed banner without a reload.",
      "Finish approval uses the same category names as the rest of Suite.",
      "Newly saved ledger rows show Photo straight away when a receipt was saved.",
      "A receipt the scan could not read opens a blank card that says the fields were not read. Other work-related expense is only a placeholder.",
      "Pro+: Instant Asset Sorter lists each purchase line as expense now or depreciate, with the $300 threshold, instant asset write-off or decline-in-value reason, and a one-tap override.",
      "A blank approve card keeps the date and vendor you typed, and Approve & save uses those fields or shows why it could not save.",
      "A faded Suite scan stops waiting sooner, and a grocery docket is not suggested as work accommodation.",
      "A phone plan line such as NBN 50/20 keeps the printed dollar amount, and the confidence label stays consistent.",
      "EOFY and the taxpayer briefing explain decline in value with the method, effective life and days held.",
      "Pro+: the Instant Asset Sorter also explains depreciation — method, life, start date, days held, this year's deduction, closing value, and write-off versus decline in value.",
    ],
  },
  {
    prNumber: 305,
    date: "2026-12-31",
    items: [
      "Suite scan and ledger fixes from the 31 December and 1 January audits, including the Instant Asset Sorter.",
    ],
  },
  {
    prNumber: 302,
    date: "2026-12-31",
    items: [
      "This release does not change Suite scans, ledgers, reports, or Pro checkout.",
    ],
  },
  {
    prNumber: 301,
    date: "2026-12-30",
    items: [
      "This release does not change Suite scans, ledgers, reports, or Pro+ checkout.",
    ],
  },
  {
    prNumber: 300,
    date: "2026-12-30",
    items: [
      "The iPhone app can start Pro or Pro+, restore purchases, and manage the Apple subscription. Stripe stays on the website.",
      "The Android app can start Pro or Pro+, restore purchases, and manage the Google Play subscription. Stripe checkout stays blocked in the store shell.",
      "A profile that already paid through Stripe, Apple or Google keeps that plan if another store later expires.",
    ],
  },
  {
    prNumber: 299,
    date: "2026-12-30",
    items: [
      "Every receipt upload opens an Approve card, a pending gallery item, or a visible error. A second scan after saving is not dropped.",
      "Approve stays off with a clear vendor message when the shop name is blank, instead of doing nothing.",
      "Faded scans leave GST and GST registration unknown when those figures were not read.",
      "EOFY Confidence Check uses mixed-GST line items and GST-free splits, so a grocery docket whose GST is not one-eleventh of the total is not flagged when the split is valid.",
      "Dashboard deductible totals use the same calculation. GST-inclusive shop lines stay inclusive; tax invoices that list ex-GST amounts keep the ex-GST lines.",
      "Saving income refreshes the review banner. New rows show Photo straight away, and the receipt gallery keeps All weeks.",
      "Breakdown by type keeps each purchase line and shows GST-free amounts with a dollar sign. Finish approval uses the same category names as the rest of Suite.",
      "Credit-note totals are not treated as line items. The ABR notice explains how the owner can set ABR_GUID.",
      "Pro and Pro+: Mixed-GST Shop Splitter divides GST-free and taxable lines, lets you mark private items, and feeds the business GST credit into BAS and EOFY. Saving is never blocked.",
    ],
  },
  {
    prNumber: 298,
    date: "2026-12-30",
    items: [
      "This release does not change Suite scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 296,
    date: "2026-12-29",
    items: [
      "Low-confidence scans open the Approve card again instead of freezing the browser tab.",
      "Finish approval on a low-confidence scan shows the confirmation boxes and the missing payment, receipt number, document kind and GST-registration fields, and uses the category name instead of the raw code.",
      "A supplier marked not registered for GST is not flagged for a $0 GST split. Tax-invoice lines listed ex-GST keep the ex-GST amount.",
      "Saving income or the first expense refreshes the review banners. Manual expenses no longer flash a missing-photo card, and income PDF previews load after save.",
      "Pro and Pro+: Live ABR ABN & GST-Registration Cross-Check looks up saved supplier ABNs and flags invalid or cancelled ABNs, GST charged by a supplier who is not registered, or $0 GST from a GST-registered supplier with no GST-free items. You can mark a flag reviewed. Saving is never blocked.",
    ],
  },
  {
    prNumber: 295,
    date: "2026-12-29",
    items: [
      "This release does not change Suite scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 294,
    date: "2026-12-28",
    items: [
      "Approve stays off on a low-confidence scan until every confirmation box is ticked, and the first Approve press saves.",
      "Saving or deleting income refreshes the Expenses review banner. Ledger rows show Photo straight away and keep the saved ABN.",
      "Mixed-GST dockets keep GST-free items in Breakdown by type. Income rows use the same type label as Edit.",
      "Pro and Pro+: Line-Item & GST-Split Reconciler flags mixed-GST or fuel receipts whose lines do not match the total before EOFY export.",
    ],
  },
  {
    prNumber: 293,
    date: "2026-12-28",
    items: [
      "This release does not change Suite scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 292,
    date: "2026-12-28",
    items: [
      "Income invoice PDFs list each billed line, and a PDF that already has a total does not flash “total not read”.",
      "A receipt that says “Not registered for GST” is treated as not GST-registered.",
      "A scan warns when the line items do not add up to the receipt total.",
    ],
  },
  {
    prNumber: 290,
    date: "2026-12-27",
    items: [
      "EOFY Confidence Check no longer flags a non-GST-registered supplier with $0 GST, or a mixed-GST receipt whose line items match the stored GST.",
      "Approving a scan now keeps the supplier ABN on the Suite expense row, including Finish approval.",
      "Pro and Pro+ ask you to confirm a low-confidence total, GST or vendor before Approve & save. Clear scans stay one tap.",
    ],
  },
  {
    prNumber: 289,
    date: "2026-12-27",
    items: [
      "This release does not change Suite scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 288,
    date: "2026-12-27",
    items: [
      "Yes — approve & save stores the scan on the first press, including a second scan without reloading.",
      "A faded scan with a total or GST that does not match the docket asks you to check those amounts before Approve.",
      "Fuel lines show the purchase total, not the pump price per litre.",
    ],
  },
  {
    prNumber: 285,
    date: "2026-12-26",
    items: [
      "The iPhone app stays inside Go Taxation Suite instead of opening Safari.",
      "The Suite header sits below the iPhone status bar and notch.",
    ],
  },
  {
    prNumber: 282,
    date: "2026-12-26",
    items: [
      "Scan with camera opens at 1.0× zoom and shows the full 1080p picture, with a zoom control when the phone allows it.",
      "Receipt, Long receipt and A4 frames line up with the reader so a till slip, a long docket or a full invoice page is cropped and read for that shape.",
    ],
  },
  {
    prNumber: 281,
    date: "2026-12-25",
    items: [
      "Pro and Pro+ can run a read-only EOFY Confidence & Substantiation Check on the saved FY ledger.",
      "The check flags claims over $300 with no stored receipt, mixed-GST supermarket or office dockets, possible duplicates, and missing or invalid ABNs.",
      "An EOFY Ledger Readiness Score lists each item with a jump to the matching ledger row.",
    ],
  },
  {
    prNumber: 280,
    date: "2026-12-25",
    items: [
      "This release does not change Suite scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 279,
    date: "2026-12-24",
    items: [
      "Yes — approve & save now stores the scan on the first press.",
      "Tax-invoice lines show GST-inclusive amounts when GST is added at the subtotal, and junk rows stay off the card.",
      "A Freshway grocery scan opens on a work-related category, and a faded photo says it is still reading.",
    ],
  },
  {
    prNumber: 278,
    date: "2026-12-24",
    items: [
      "Scan with camera stays at 1080p on the shutter as well as the preview.",
      "Dim phone photos are contrast-lifted, and a blurry scan stops retrying before the upload times out.",
    ],
  },
  {
    prNumber: 277,
    date: "2026-12-23",
    items: [
      "This release does not change Suite scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 276,
    date: "2026-12-24",
    items: [
      "Approving or deleting a Suite expense or income row refreshes totals, ledger lines and photos without a page reload.",
      "Uploading an income PDF opens the Income tab so the approve card is visible immediately.",
      "Handwritten dockets keep the total and GST, and hide garbled OCR fragments in the itemised breakdown.",
      "Pro+ can download a multi-year depreciation schedule for assets over $300.",
      "Pro scans with $0 GST show whether the supplier is registered for GST.",
    ],
  },
  {
    prNumber: 275,
    date: "2026-12-23",
    items: [
      "This release does not change Suite scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 274,
    date: "2026-12-23",
    items: [
      "This release does not change Suite scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 273,
    date: "2026-12-23",
    items: [
      "This release does not change Suite scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 272,
    date: "2026-12-23",
    items: [
      "This release does not change Suite scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 271,
    date: "2026-12-23",
    items: [
      "This release does not change Suite scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 270,
    date: "2026-12-22",
    items: [
      "This release does not change Suite scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 269,
    date: "2026-12-22",
    items: [
      "This release does not change Suite scans, ledgers, or reports.",
    ],
  },
  {
    prNumber: 268,
    date: "2026-12-24",
    items: [
      "A medium-fade mixed-GST grocery receipt fills the total, GST and line items.",
      "Heavy or near-illegible photos do not show OCR garbage as the shop name or a guessed date.",
      "A handwritten docket fills the printed date and hides unreadable line descriptions.",
    ],
  },
  {
    prNumber: 267,
    date: "2026-12-22",
    items: [
      "Approve on a scanned receipt saves it to the ledger and clears Needs approval, or shows the server error if the save is rejected.",
      "Income and Expenses lists refresh after save, edit, Approve and delete without a page reload.",
      "Deleting several ledger rows quickly keeps each remaining line in place.",
    ],
  },
  {
    prNumber: 266,
    date: "2026-12-23",
    items: [
      "Approving a hardware receipt keeps every scanned line, including Safety boots.",
      "Clear receipts fill the invoice number and printed payment method.",
      "A supplier who is not GST registered is labelled Invoice, and dinner scans still use the dinner meal slot.",
    ],
  },
  {
    prNumber: 265,
    date: "2026-12-22",
    items: [
      "Expenses and Income lists refresh as soon as a save, edit or delete succeeds, without a page reload.",
      "Deleting several ledger rows quickly locks each Delete button and applies the removals in order so none are dropped.",
    ],
  },
  {
    prNumber: 264,
    date: "2026-12-22",
    items: [
      "Fuel approve cards keep the litre line and drop a repeated fuel total.",
      "Invoice lines keep the job description without the quantity and unit-price columns.",
      "Receipt and invoice numbers fill in on clear dockets, including a hotel folio.",
      "A credit note breakdown stays negative, and a supplier who is not GST registered is labelled Invoice.",
    ],
  },
  {
    prNumber: 263,
    date: "2026-12-21",
    items: [
      "Approve stays off until a missing receipt date is entered, and a GST figure that does not match the total is flagged.",
      "A faded diesel docket that invents a wild total asks for a retake instead of a silent save.",
      "Owner-driver invoices keep the payer and drop a trailing quantity from the description.",
      "Fuel dockets list the grade, litres and pump price. EFTPOS, clipped shop names and stray line-item letters are cleaned up.",
    ],
  },
  {
    prNumber: 262,
    date: "2026-12-19",
    items: [
      "The EOFY checklist treats recorded business invoices as sales, and BAS quarters refresh without a reload.",
      "Expense category names match on the ledger, EOFY report and forecast.",
      "A hotel folio keeps the room line, a workshop invoice date follows the due date, and a fuel total is checked against litres.",
      "Approve fills a blank shop name from the ABN panel. TAXABLE summary lines stay off the purchase list, and a cut-off suburb is trimmed from the shop name.",
    ],
  },
  {
    prNumber: 258,
    date: "2026-12-18",
    items: [
      "The iPhone app still scans a receipt at the same photo size, and Face ID still unlocks only this app.",
    ],
  },
  {
    prNumber: 257,
    date: "2026-12-18",
    items: [
      "A parking total follows the GST. A one-digit slip on the total line is not saved, and “GST included” is not listed as a purchase.",
      "A hardware total is not replaced by the GST when the purchases add up to eleven times that GST. The same item is not listed twice.",
      "A receipt dated 11/11/2026 stays 11 November when one read of the photo drops the first 1.",
    ],
  },
  {
    prNumber: 256,
    date: "2026-12-18",
    items: [
      "A faded phone photo still fills the shop, the total and the GST when those figures are on the slip.",
      "The total is the one that matches the GST. The receipt number is not taken from the ABN.",
      "A missing shop name or date on a readable photo is read from the top of the original picture.",
    ],
  },
  {
    prNumber: 255,
    date: "2026-12-18",
    items: [
      "A sideways phone photo is turned upright once, so the receipt is not read upside down.",
      "A photo that is too blurry or faded to read asks for a retake. A nonsense shop name is left blank.",
    ],
  },
  {
    prNumber: 254,
    date: "2026-12-18",
    items: [
      "A phone photo stored on its side, including an HEIC photo, is turned upright before the scanner reads it.",
      "If the date cannot be read, the field stays blank so the receipt is not saved into the wrong BAS quarter. A date that was read is filled in with no extra warning.",
      "GST is not taken as the total. A photo that is too blurry, dark or faded asks you to retake it in good light.",
    ],
  },
  {
    prNumber: 253,
    date: "2026-12-18",
    items: [
      "A tax invoice keeps the invoice date. A due date on the same page is not used as the transaction date.",
      "An ABN printed on the line below the ABN label is kept, including when the first read of the photo leaves it blank.",
    ],
  },
  {
    prNumber: 252,
    date: "2026-12-18",
    items: [
      "GST on a fully taxable receipt is corrected when one digit was misread, so a $65.45 total keeps GST of $5.95. A mixed GST-free receipt keeps the GST printed on it.",
      "An ABN on the line below the ABN label is kept when one reading finds it and the other comes back blank.",
      "A tax invoice uses the invoice date. The due date is not filled in as the transaction date.",
      "Business insurance is shown as Business insurance on the Suite approval card, not as a raw category name.",
    ],
  },
  {
    prNumber: 251,
    date: "2026-12-17",
    items: [
      "A receipt that already has a total no longer says the total was not read, and a complete scan is not marked Needs review when there is nothing to fix.",
      "Fuel litres and the diesel fuel-tax credit appear only on a fuel purchase. Unleaded, petrol, E10 and AdBlue do not fill in diesel litres.",
      "Tax invoices keep the supplier, the invoice date and the GST-inclusive total. Building materials are supplies, and a business insurance premium is insurance.",
    ],
  },
  {
    prNumber: 250,
    date: "2026-12-17",
    items: [
      "Approving, saving, discarding or deleting an expense or income updates the ledger, the approval card and the totals straight away.",
      "Deleting an entry twice, or several in a row, no longer shows “Entry already deleted”.",
      "Switching BAS quarters shows that quarter’s worksheet.",
      "Forecast opens for Pro and the primary mod without a payment error. Free accounts are not sent a failed forecast request.",
      "A photo the scanner cannot read finishes sooner, instead of sitting on the scan for a long time.",
      "Uploading an income PDF no longer downloads a file on its own.",
    ],
  },
  {
    prNumber: 249,
    date: "2026-12-17",
    items: [
      "A photo of a receipt on a dark background is straightened and cropped to the white slip before it is read.",
      "A tax invoice uses the business name under the heading. A banner fragment or a payment note is not used as the business.",
    ],
  },
  {
    prNumber: 248,
    date: "2026-12-17",
    items: [
      "A more tilted phone photo is straightened before the scanner reads the vendor, date, total and GST.",
      "A mixed GST receipt keeps the printed GST in the GST field, ticks GST registered, and does not add an employer super estimate.",
      "A tax invoice uses the business name and the invoice date. The line description and the due date stay out of those fields.",
      "An invoice saved as a picture is read from a sharper page image when the PDF text itself is unreadable.",
    ],
  },
  {
    prNumber: 247,
    date: "2026-12-17",
    items: [
      "A tilted or rotated phone photo is straightened before the scanner reads it.",
      "Parking, tolls and tax-affairs categories use the same official name on the scan, the approval screen, the ledger and the EOFY report.",
      "Receipt and invoice dates follow the Australian day on the document. A missing date or business name is highlighted for you to fill in.",
      "The business on a tax invoice is the issuer, not the Bill to line, and a credit note is entered as a negative amount.",
      "Diesel litres are read only on a fuel receipt. A low-confidence scan, or a total that is the same as the GST line, is marked for review.",
    ],
  },
  {
    prNumber: 246,
    date: "2026-12-17",
    items: [
      "Approving a receipt from the gallery keeps GST of $0.00 when the supplier is not GST registered. BAS 1B uses that figure.",
      "Expenses and Work-related claims use the same deductible amount as the dashboard, including decline in value for tools over $300.",
    ],
  },
  {
    prNumber: 245,
    date: "2026-12-17",
    items: [
      "Each receipt keeps the GST printed on it, including $0.00 and a credit note.",
      "BAS 1B adds that stored GST. BAS G1 is the GST-inclusive sales total, and Suite shows capital purchases at G10.",
      "A credit note is saved as a negative amount, so it reduces purchases, GST credits and deductions.",
      "Dashboard, Expenses, the taxpayer briefing and the EOFY report use the same deductible figure, and say when a tool over $300 is a decline in value.",
      "An open scan is not counted until you approve it.",
    ],
  },
  {
    prNumber: 244,
    date: "2026-12-03",
    items: [
      "On iPhone, Scan with camera uses the document scanner and saves the photo through the same upload.",
      "Face ID or Touch ID can unlock the iPhone app. Signing out, and how long you stay signed in, stay the same.",
      "Optional BAS and tax-date reminders can be turned on from Profile. They stay off until you allow them.",
      "Subscribe and upgrade buttons are not shown in the iPhone app.",
    ],
  },
  {
    prNumber: 243,
    date: "2026-12-02",
    items: [
      "A slow PDF upload saves the file and finishes reading in the background.",
      "If the server is busy, the message says to check Needs approval before uploading again.",
    ],
  },
  {
    prNumber: 242,
    date: "2026-12-02",
    items: [
      "Faded fuel receipts use litres times the pump price when the printed total does not agree.",
      "A wrong small total is left blank to check, instead of being saved.",
      "A grocery docket is not filed as fuel. Invoice dates are used ahead of due dates.",
    ],
  },
  {
    prNumber: 241,
    date: "2026-12-01",
    items: [
      "The receipt camera still is a full-size photo. The live preview stays smooth.",
      "A daytime coffee is filed as lunch, and a noisy shop name is left blank for review.",
    ],
  },
  {
    prNumber: 240,
    date: "2026-12-01",
    items: [
      "The receipt camera preview is smooth again. A4 and long receipts still use the amber frame.",
      "The photo is taken from that frame when you tap the shutter.",
    ],
  },
  {
    prNumber: 239,
    date: "2026-12-01",
    items: [
      "A tax invoice shows the business name, not the invoice number.",
      "Officeworks is the vendor, not the suburb. A printed GST amount is not used as the total. Hardware stays tools and equipment.",
    ],
  },
  {
    prNumber: 238,
    date: "2026-11-30",
    items: [
      "A tax invoice shows the business that issued it, who it was billed to, and the invoice number.",
      "Workwear is clothing. Hardware is tools and equipment. A printed GST amount is kept when it is under one-eleventh of the total.",
    ],
  },
  {
    prNumber: 237,
    date: "2026-11-29",
    items: [
      "A scanned invoice opens as business income, with the document kind, ABN and the business that issued it.",
      "Accounting fees go to tax affairs. Hardware and sawmill receipts are tools and equipment. GST follows the printed total.",
    ],
  },
  {
    prNumber: 236,
    date: "2026-11-28",
    items: [
      "A scanned invoice opens as business income, with the document kind, payer and ABN filled in.",
      "Discard clears the unsaved income form. GST cannot be larger than the receipt total.",
    ],
  },
  {
    prNumber: 235,
    date: "2026-11-27",
    items: [
      "A scanned invoice is saved as business income, with the payer, the ABN and the GST on the GST line.",
      "Parking is on the expense category list. A faded photo that cannot be read is left blank for you to check.",
    ],
  },
  {
    prNumber: 234,
    date: "2026-11-26",
    items: [
      "iPhone HEIC photos are converted on the server when the phone cannot do it.",
      "Tax invoices use the invoice date, business or owner-driver income, the GST dollars and the ex-GST amount.",
      "A shop receipt is not treated as an invoice to a customer. A date the scan did not read is left blank.",
    ],
  },
  {
    prNumber: 233,
    date: "2026-11-25",
    items: [
      "Every update is checked by scanning a real receipt photo before it can ship. An empty read cannot pass that check.",
      "A blank photo is reported as a failed read, not as a receipt with no compliance flags.",
    ],
  },
  {
    prNumber: 232,
    date: "2026-11-25",
    items: [
      "Income saves again for salary, business sales and other assessable income. The review card includes GST.",
      "A receipt the scanner cannot read shows as an error, not 'within ATO policy'. HEIC photos convert on the server.",
      "A tax invoice is business income, dated from the invoice date, with ABN, GST and the ex-GST amount. Employee tools over $300 use decline in value.",
    ],
  },
  {
    prNumber: 231,
    date: "2026-11-24",
    items: [
      "A receipt or invoice the scanner cannot read asks you to try again or enter it manually. Sample amounts are not invented.",
      "Phone photos keep their orientation and more detail. The Suite scanner retries if the server is waking up.",
      "An invoice scanned on Expenses is flagged so it can be saved as income. Low-confidence fields are marked for you to check.",
    ],
  },
  {
    prNumber: 230,
    date: "2026-11-24",
    items: [
      "ABNs are read from spaced, dotted and unspaced numbers on receipts and invoices, including the income uploader.",
      "An invoice's taxable income leaves out the GST. The EOFY PDF is branded Go Taxation Suite.",
      "The review banner updates after you add income or expenses. Receipt checks use general wording. A bank line starting with TAX; drops that prefix, and the CSV preview clears after import.",
    ],
  },
  {
    prNumber: 229,
    date: "2026-11-23",
    items: [
      "The EOFY PDF is named suite-eofy and uses Suite categories. Work-car fuel stays on D1. Stationery is not the driver logbook label.",
      "The GST $75,000 tracker counts business income excluding GST. Salary is left out. From 1 July 2026 the $18,201–$45,000 rate is 15%.",
      "The annual salary target counts salary and wages. A business invoice is not added to that percentage.",
      "Bank CSV rows that look personal, such as food delivery, start unticked. Receipt and invoice ABNs, GST, the issue date and the document kind are shown on the scan.",
    ],
  },
  {
    prNumber: 228,
    date: "2026-11-22",
    items: [
      "The primary mod user list loads only after you open that panel. Other people's names and emails are not on the page before then.",
      "BAS G1 and 1A no longer count salary, wages or allowances as GST sales.",
      "Importing a bank CSV stays on the page you were using.",
    ],
  },
  {
    prNumber: 227,
    date: "2026-11-21",
    items: [
      "A possible duplicate asks once whether to save anyway, and an old photo that is not on the ledger no longer blocks the save.",
      "Deleting an expense or income row also removes its photo from the gallery.",
      "The manual expense category list includes Fuel (work car). The vendor warning appears only when the vendor is empty.",
      "The Dashboard counts documents still awaiting approval. Support mail uses the Suite address.",
    ],
  },
  {
    prNumber: 226,
    date: "2026-11-20",
    items: [
      "Approving an invoice finishes, or shows an error, instead of freezing on Saving remittance.",
      "Saved expenses, including fuel, stay on the Expenses list and can be deleted.",
      "Approving a BP receipt keeps the vendor you can see and stays on Expenses.",
    ],
  },
  {
    prNumber: 225,
    date: "2026-11-19",
    items: [
      "Forecast and the EOFY report name income and deductions with the individual tax return labels.",
    ],
  },
  {
    prNumber: 224,
    date: "2026-11-19",
    items: [
      "Scanning a receipt or invoice sends the photo again. A failed scan no longer tells you to start a local server.",
    ],
  },
  {
    prNumber: 223,
    date: "2026-11-17",
    items: [
      "A tax invoice keeps the customer, the issue date and the GST amount, and you pick an income type before it is saved.",
      "BP, Ampol, Shell, 7-Eleven and Caltex fuel receipts save as Fuel (work car) when that is the category on screen.",
      "The EOFY report shows the $75,000 GST turnover tracker, your tax bracket, and an instant asset write-off flag. The $300 evidence warning stays.",
      "Bank CSV lines for Telstra, Optus, Vodafone and client invoices are suggested before you import them.",
    ],
  },
  {
    prNumber: 222,
    date: "2026-11-06",
    items: [
      "Saving your profile shows green text under each field once that choice is active.",
    ],
  },
  {
    prNumber: 221,
    date: "2026-11-06",
    items: [
      "Expected income on your profile shows on the dashboard and Forecast as how close this year is. Changing registration type, employer or expected income updates that figure straight away.",
      "Your profile introduces you by name as you type, including occupation, registration and GST.",
      "The EOFY report and travel figures pick up registration, occupation, employer and expected income as soon as the profile saves.",
    ],
  },
  {
    prNumber: 220,
    date: "2026-11-04",
    items: [
      "Add receipt puts the photo in the receipt photos and the income document photos straight away. A restart is no longer needed to see that it saved.",
    ],
  },
  {
    prNumber: 219,
    date: "2026-11-04",
    items: [
      "The live scan picture focuses on the receipt or invoice inside the amber frame, and a tap on the page refocuses it.",
    ],
  },
  {
    prNumber: 218,
    date: "2026-11-04",
    items: [
      "The camera picture on screen uses the full preview, so a receipt stays sharp.",
      "Autofocus stays with the camera. A guessed focus distance is no longer applied.",
    ],
  },
  {
    prNumber: 217,
    date: "2026-11-04",
    items: [
      "A close receipt or invoice still gets a focus attempt when the camera does not report focus, and the saved photo uses the camera's own pixels.",
    ],
  },
  {
    prNumber: 216,
    date: "2026-11-04",
    items: [
      "The camera focuses on the page inside the amber frame instead of jumping to the largest sensor size.",
      "Tap the page if it looks soft. The shutter waits for that focus before the photo is taken.",
    ],
  },
  {
    prNumber: 215,
    date: "2026-11-04",
    items: [
      "An open app loads a new version on its own while you are using it.",
      "Delete removes a receipt photo or PDF even when the file is already missing. The amount in the ledger stays.",
      "A photo or PDF that does not save on the server is not left behind as an empty card. Upload that document again.",
      "Uploading a receipt or payslip that matches a saved entry on the same day and amount asks before it is added again.",
    ],
  },
  {
    prNumber: 214,
    date: "2026-11-04",
    items: [
      "Saving a receipt keeps the photo or PDF on the server disk. The amount is no longer stored without the file.",
      "A document that already says the photo is missing still needs to be uploaded once. Later updates keep that file.",
    ],
  },
  {
    prNumber: 213,
    date: "2026-11-03",
    items: [
      "Scan with camera stays open while camera access is still a prompt. It closes and explains how to turn Camera on only when access was refused.",
    ],
  },
  {
    prNumber: 212,
    date: "2026-11-03",
    items: [
      "Invoice and receipt photos are saved on the server disk with your tax records. A new version no longer leaves them in a temporary container folder.",
      "If a photo is still on the server or in a backup, it is put back. A photo that was already removed needs to be uploaded again.",
    ],
  },
  {
    prNumber: 211,
    date: "2026-11-03",
    items: [
      "Invoice and receipt photos stay on the server when a new version is published.",
      "If a photo went missing after an update and a backup still has it, that file is put back.",
    ],
  },
  {
    prNumber: 210,
    date: "2026-11-03",
    items: [
      "Scan with camera uses an A4-shaped frame so a full invoice page fits, including the corners.",
      "Receipt and Long receipt are still there for a till slip or a longer docket.",
      "The camera keeps focus on the page and asks for a sharper photo.",
    ],
  },
  {
    prNumber: 209,
    date: "2026-11-03",
    items: [
      "This Updates page lists each version shipped to Go Taxation Suite, with a short summary of what changed.",
      "Questions about an update can go to support@gotaxationhub.com or the contact form on this page.",
    ],
  },
  {
    prNumber: 206,
    date: "2026-11-03",
    items: [
      "Add receipt, Edit and Delete on the ledgers use the same text colour and weight as Refresh invoice dates.",
      "Delete is a brighter red, so it is easier to see beside the other row buttons.",
      "Ledger text and the buttons on each row are easier to read.",
      "The Android app takes one photo at a time with the camera or the system photo picker. It does not ask for access to the whole photo library.",
      "When a scan finishes on the server, the phone shows those totals instead of an older read.",
    ],
  },
  {
    prNumber: 201,
    date: "2026-10-25",
    items: [
      "Income gallery thumbnails load from the saved document, including PDF payslips.",
      "A failed PDF read no longer leaves a blank stub saved on the remittance.",
    ],
  },
  {
    prNumber: 199,
    date: "2026-10-25",
    items: [
      "Open and download a receipt or payslip without leaving the app.",
      "Open PDF sits in the receipt viewer header.",
    ],
  },
  {
    prNumber: 198,
    date: "2026-10-25",
    items: [
      "EOFY PDF tables wrap long fields so the text is not cut off.",
      "PDF headings stay with the table row that follows them.",
    ],
  },
  {
    prNumber: 196,
    date: "2026-10-25",
    items: [
      "Fixed a freeze when opening the app that came from the lodgement brief refreshing in a loop.",
    ],
  },
  {
    prNumber: 195,
    date: "2026-10-25",
    items: [
      "You can start on Pro+ from the plan screen without buying Pro first.",
    ],
  },
  {
    prNumber: 194,
    date: "2026-10-25",
    items: [
      "Pro+ accountant packs include a taxpayer briefing for PAYG, sole trader and partnership.",
    ],
  },
  {
    prNumber: 193,
    date: "2026-10-25",
    items: [
      "The lodgement brief on the accountant pack follows the entity type and is included for Pro+.",
    ],
  },
];

function versionLabel(prNumber) {
  return formatVersionLabel(prNumber);
}

function listPatchNotes() {
  return PATCH_NOTES.map((note) => ({
    prNumber: note.prNumber,
    date: note.date,
    version: versionLabel(note.prNumber),
    items: note.items.slice(),
  }));
}

function currentPatchNote() {
  return listPatchNotes()[0] || null;
}

module.exports = {
  PATCH_NOTES,
  HAULAGE_PR_NUMBER,
  versionLabel,
  listPatchNotes,
  currentPatchNote,
};
