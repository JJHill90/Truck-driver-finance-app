const fs = require("fs");
const path = require("path");

const privacy = fs.readFileSync(path.join(__dirname, "public/privacy.html"), "utf8");
const terms = fs.readFileSync(path.join(__dirname, "public/terms.html"), "utf8");
const support = fs.readFileSync(path.join(__dirname, "public/support.html"), "utf8");
const welcomeSupport = fs.readFileSync(path.join(__dirname, "public/welcome-support-suite.html"), "utf8");
const hubPrivacy = fs.readFileSync(path.join(__dirname, "public/privacy-driverhub.html"), "utf8");
const hubTerms = fs.readFileSync(path.join(__dirname, "public/terms-driverhub.html"), "utf8");
const hubSupport = fs.readFileSync(path.join(__dirname, "public/welcome-support-driverhub.html"), "utf8");
const taxSupport = fs.readFileSync(path.join(__dirname, "public/welcome-support-taxationhub.html"), "utf8");
const taxPrivacy = fs.readFileSync(path.join(__dirname, "public/privacy-taxationhub.html"), "utf8");
const taxTerms = fs.readFileSync(path.join(__dirname, "public/terms-taxationhub.html"), "utf8");

describe("public legal pages", () => {
  it("Suite privacy is Go Taxation Suite only — no Driver Hub or driver apps", () => {
    expect(privacy).toMatch(/Privacy Policy/i);
    expect(privacy).toMatch(/Go Taxation Suite/);
    expect(privacy).toMatch(/photograph or upload receipts/i);
    expect(privacy).toMatch(/Delete account/i);
    expect(privacy).toMatch(/do not use receipt photos for advertising/i);
    expect(privacy).toMatch(/does not lodge a BAS or tax return/i);
    expect(privacy).not.toMatch(/Driver Hub/i);
    expect(privacy).not.toMatch(/Taxation Hub/i);
    expect(privacy).not.toMatch(/Fuel Hub/i);
    expect(privacy).not.toMatch(/truck-driver/i);
    expect(privacy).not.toMatch(/work vehicle/i);
    expect(privacy).toMatch(/rel="canonical" href="https:\/\/gotaxationsuite\.com\/privacy"/);
  });

  it("Suite terms keep honest tax wording and Suite-only Stripe prices", () => {
    expect(terms).toMatch(/Go Taxation Suite/);
    expect(terms).toMatch(/not an official ATO product/i);
    expect(terms).toMatch(/does not lodge a BAS or income-tax return/i);
    expect(terms).toMatch(/auto-renew/i);
    expect(terms).toMatch(/Stripe Customer Portal/i);
    expect(terms).toMatch(/Restore purchases/i);
    expect(terms).toMatch(/\$10 \/ month or \$110 \/ year/);
    expect(terms).toMatch(/\$18 \/ month or \$190 \/ year/);
    expect(terms).not.toMatch(/Driver Hub/i);
    expect(terms).not.toMatch(/Taxation Hub/i);
    expect(terms).not.toMatch(/Fuel Hub/i);
    expect(terms).not.toMatch(/\$5 \/ month or \$60 \/ year/);
    expect(terms).toMatch(/rel="canonical" href="https:\/\/gotaxationsuite\.com\/terms"/);
  });

  it("Suite support page is store-safe and Suite-only", () => {
    expect(support).toMatch(/Support — Go Taxation Suite|Support<\/h1>/);
    expect(support).toMatch(/support@gotaxationhub.com/);
    expect(support).toMatch(/Delete account/i);
    expect(support).not.toMatch(/Driver Hub/i);
    expect(support).not.toMatch(/Taxation Hub/i);
    expect(support).not.toMatch(/Fuel Hub/i);
  });

  it("Suite website support is store-safe, with contact form and FAQ", () => {
    expect(welcomeSupport).toMatch(/Support — Go Taxation Suite|Support<\/h1>/);
    expect(welcomeSupport).toMatch(/support@gotaxationhub.com/);
    expect(welcomeSupport).toMatch(/Delete account/i);
    expect(welcomeSupport).toMatch(/id="support-contact-form"/);
    expect(welcomeSupport).toMatch(/FAQ/);
    expect(welcomeSupport).toMatch(/How each tab works/);
    expect(welcomeSupport).not.toMatch(/Driver Hub/i);
    expect(welcomeSupport).not.toMatch(/Taxation Hub/i);
    expect(welcomeSupport).not.toMatch(/Fuel Hub/i);
  });

  it("Driver Hub keeps a separate privacy page for the website footer", () => {
    expect(hubPrivacy).toMatch(/GoTaxation Hub/);
    expect(hubPrivacy).toMatch(/The Driver's Tax App/);
    expect(hubPrivacy).not.toMatch(/Fuel Hub/i);
    expect(hubPrivacy).not.toMatch(/Driver Hub/i);
    expect(hubPrivacy).toMatch(/does not lodge a BAS or tax return/i);
    expect(hubPrivacy).toMatch(/rel="canonical" href="https:\/\/gotaxationhub\.com\/privacy"/);
  });

  it("Driver Hub terms and support canonicals point at gotaxationhub.com", () => {
    expect(hubTerms).toMatch(/GoTaxation Hub/);
    expect(hubTerms).toMatch(/The Driver's Tax App/);
    expect(hubTerms).not.toMatch(/Fuel Hub/i);
    expect(hubTerms).not.toMatch(/Driver Hub/i);
    expect(hubTerms).toMatch(/\$5 \/ month or \$60/);
    expect(hubTerms).toMatch(/rel="canonical" href="https:\/\/gotaxationhub\.com\/terms"/);
    expect(hubSupport).toMatch(/rel="canonical" href="https:\/\/gotaxationhub\.com\/support"/);
    expect(hubSupport).not.toMatch(/Fuel Hub/i);
  });

  it("GoTaxation Hub legal and support pages use the Hub inbox", () => {
    expect(hubPrivacy).toMatch(/support@gotaxationhub\.com/);
    expect(hubSupport).toMatch(/support@gotaxationhub\.com/);
    expect(taxPrivacy).toMatch(/support@gotaxationhub\.com/);
    expect(taxTerms).toMatch(/support@gotaxationhub\.com/);
    expect(taxSupport).toMatch(/support@gotaxationhub\.com/);
    expect(hubPrivacy).not.toMatch(/godriverhub/i);
    expect(hubSupport).not.toMatch(/godriverhub/i);
  });

  it("Go Taxation Suite support pages use the GoTaxation Hub inbox and drop the old Hub domain", () => {
    expect(support).toMatch(/support@gotaxationhub\.com/);
    expect(welcomeSupport).toMatch(/support@gotaxationhub\.com/);
    expect(privacy).toMatch(/support@gotaxationhub\.com/);
    expect(support).not.toMatch(/godriverhub/i);
    expect(welcomeSupport).not.toMatch(/godriverhub/i);
    expect(privacy).not.toMatch(/godriverhub/i);
  });
});
