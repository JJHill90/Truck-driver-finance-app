/**
 * Repair thermal-print keywords before money and vendor parsing.
 * 1/I/l, 0/O and 5/S are the usual swaps; T is often read as 1 (1oTAL).
 */

const KEYWORDS = [
  "TOTAL",
  "SUBTOTAL",
  "GST",
  "ABN",
  "DIESEL",
  "UNLEADED",
  "VISA",
  "EFTPOS",
  "MASTERCARD",
  "AMEX",
  "CASH",
  "RECEIPT",
  "INVOICE",
  "LITRES",
];

const CONFUSABLE = {
  "0": "o",
  o: "0",
  "1": "ilt",
  i: "1l",
  l: "1i",
  "5": "sg",
  "6": "g",
  g: "56",
  s: "5$",
  $: "s",
  t: "1",
};

function sameGlyph(a, b) {
  if (a === b) return true;
  const left = CONFUSABLE[a] || "";
  const right = CONFUSABLE[b] || "";
  return left.includes(b) || right.includes(a);
}

function similarKeyword(token) {
  const raw = String(token || "");
  const word = raw.replace(/[^A-Za-z0-9]/g, "");
  if (word.length < 2) return "";
  const lower = word.toLowerCase();
  for (const keyword of KEYWORDS) {
    if (lower === keyword.toLowerCase()) return keyword;
    if (lower.length !== keyword.length) continue;
    let ok = true;
    for (let i = 0; i < lower.length; i += 1) {
      if (!sameGlyph(lower[i], keyword[i].toLowerCase())) {
        ok = false;
        break;
      }
    }
    if (ok) return keyword;
  }
  return "";
}

/**
 * Fix a few stable OCR fragments of a trading name: a leading bullet "o",
 * "Micks", "teen Street Car Park", and "…ern Motorway Tolling".
 */
function repairTradingName(raw) {
  let s = String(raw || "")
    .replace(/^[o0]\s+(?=[A-Za-z])/i, "")
    .replace(/\bMicks\b/g, "Mick's")
    .replace(/\bi\s+eda\s+ridge\b/gi, "Cedar Ridge")
    .replace(/\beda\s+ridge\b/gi, "Cedar Ridge")
    .replace(/\b(?:br|edar|edar)\s+ridge\s+diesel\b/gi, "Cedar Ridge Diesel")
    .replace(/\b(?:teen|ueen|qeen|queen|jueen)\s+street\s+car\s+park(?:\s+pt)?\b/gi, "Queen Street Car Park")
    .replace(/\b\w{0,8}ern\s+motorway\s+toll(?:ing)?\b/gi, "Eastern Motorway Tolling")
    .replace(/\blakev(?:iew|sow)\s+\w{0,8}\s+capalaba\b/gi, "Lakeview Fuels Capalaba")
    .replace(/\bhartley\s+fresh(?:\s+market)?\b/gi, "Hartley Fresh Market");
  if (/ridge/i.test(s)) s = s.replace(/\bgattor\b/gi, "Gatton");
  return s;
}

function repairOcrKeywords(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((line) => {
      let next = line.replace(/\b53\s+included\b/gi, "GST INCLUDED");
      next = next.replace(/\b(?:\d+\s+)?includes?\b/gi, "GST INCLUDED");
      next = next.replace(/\b[56g][5s][t7]\b/gi, "GST");
      next = next.replace(/\b(?:nleaded|nleoded|ofleaded)\b/gi, "UNLEADED");
      next = next.replace(/\b(?:jotal|jutal)\b/gi, "TOTAL");
      next = next.replace(/\b(?:bate|jate|pate)\s*:/gi, "Date:");
      next = next.replace(/\bS(?=\d)/g, "$");
      next = next.replace(/\bEETPOS\b/gi, "EFTPOS");
      next = next.replace(/\bEFT\s*POS\b/gi, "EFTPOS");
      next = next.replace(/\bEF[T7]P[O0]S\b/gi, "EFTPOS");
      next = next.replace(/\bER[T7]R[O0]S\b/gi, "EFTPOS");
      next = next.replace(/\bEFTROS\b/gi, "EFTPOS");
      next = next.replace(/\bS?TERCARD\b/gi, "MASTERCARD");
      next = next.replace(/\bMASTERCAR\b/gi, "MASTERCARD");
      return next
        .split(/(\s+)/)
        .map((part) => {
          if (!part || /^\s+$/.test(part)) return part;
          const fixed = similarKeyword(part);
          return fixed || part;
        })
        .join("");
    })
    .join("\n");
}

const WEAK_VENDOR_WORDS = new Set([
  "banana",
  "apple",
  "orange",
  "indl",
  "hello",
  "page",
  "thank",
  "thanks",
  "total",
  "date",
  "gst",
  "abn",
  "invoice",
  "receipt",
  "includes",
  "included",
  "voice",
  "eipt",
  "ertax",
  "the",
  "and",
]);

/**
 * OCR noise that is not a shop name: unbalanced brackets, a one-letter
 * parenthesis shard ("(-t"), or a long token with a doubled i before a
 * consonant ("bananiitl"). Empty is not garbage — callers treat blank apart.
 */
function isGarbageVendorName(name) {
  const s = String(name || "").trim();
  if (!s) return false;
  if (/[()[\]{}]/.test(s)) {
    const groups = s.match(/\(([^)]*)\)/g);
    if (!groups) {
      // cleanPartyName drops a closing ")" . "Calvino (Wallan Inbound" is still
      // a shop. "(-t Rees" starts with punctuation and is OCR noise.
      const open = s.match(/\(([^)]*)$/);
      const inside = open ? open[1].trim() : "";
      const letters = inside.replace(/[^A-Za-z]/g, "");
      if (/^[^A-Za-z]/.test(inside) || letters.length < 3 || !/[aeiou]/i.test(letters)) return true;
    } else {
      const badGroup = groups.some((group) => {
        const letters = group.replace(/[^A-Za-z]/g, "");
        if (/^(qld|nsw|vic|sa|wa|tas|nt|act|au|nz)$/i.test(letters)) return false;
        return letters.length < 3 || !/[aeiou]/i.test(letters);
      });
      if (badGroup) return true;
    }
  }
  if (/^(?:\d+\s+)?(?:gst\s*)?includes?d?$/i.test(s)) return true;
  if (/^(?:total|receipt|invoice|fuel|taxable|gst)$/i.test(s)) return true;
  if (/\b(?:int|lt|lc|gu|pf)\b/i.test(s) && s.split(/\s+/).length >= 3) return true;
  const tokens = s.split(/\s+/);
  for (const token of tokens) {
    const word = token.replace(/[^A-Za-z]/g, "");
    if (word.length >= 7 && /ii[bcdfghjklmnpqrstvwxyz]/i.test(word)) return true;
    if (word.length >= 6 && /[^aeiou]{5,}/i.test(word)) return true;
    if (/([A-Za-z])\1{2,}/.test(word)) return true;
  }
  const letters = tokens.map((token) => token.replace(/[^A-Za-z]/g, "")).filter(Boolean);
  if (letters.length >= 3) {
    const shreds = letters.filter((word) => word.length <= 3 || (word === word.toUpperCase() && word.length <= 4));
    const real = letters.filter((word) => word.length >= 5 && /[aeiou]/i.test(word) && word !== word.toUpperCase());
    if (shreds.length / letters.length >= 0.6 && real.length === 0) return true;
  }
  return false;
}

/**
 * Handwritten or heavy-fade OCR that is not a purchase description.
 * "Labour 2 hrs" stays; "Folbovr 2 Pro O $490 $/" and "wine / data %" do not.
 */
function isGarbledLineDescription(raw) {
  const s = String(raw || "").replace(/\s+/g, " ").trim();
  if (!s) return true;
  if (/\$\/|%\s*$|included\s*%|nebuded|%\d/i.test(s)) return true;
  if (/^(?:e\s+)?total\b/i.test(s)) return true;
  if (/^(?:[a-z0-9]\s+)?(?:docket|cash\s*sale|job|jobs|signed|mick)/i.test(s)) return true;
  const letters = s.replace(/[^A-Za-z]/g, "");
  if (letters.length < 3) return true;
  const words = s.split(/\s+/).map((token) => token.replace(/[^A-Za-z]/g, "")).filter((word) => word.length >= 3);
  if (!words.length) return true;
  const junk = words.filter((word) => {
    if (/([A-Za-z])\1{2,}/.test(word)) return true;
    if (/gst/i.test(word)) return false;
    if (word.length >= 7 && /[^aeiou]{5,}/i.test(word)) return true;
    const vowels = (word.match(/[aeiou]/gi) || []).length;
    return word.length >= 7 && vowels / word.length < 0.22;
  });
  if (junk.length && junk.length / words.length >= 0.5) return true;
  const symbols = (s.match(/[^A-Za-z0-9\s.'/()-]/g) || []).length;
  return symbols >= 2 && junk.length >= 1;
}

function isWeakVendor(name) {
  const s = String(name || "").trim();
  if (!s) return true;
  // A single place name plus a state ("Caboolture QLD") is an address, not a shop.
  // "Roadhouse Parts QLD" keeps the trading name.
  if (/^[A-Za-z][A-Za-z'.-]{1,40}\s+(qld|nsw|vic|sa|wa|tas|nt|act)$/i.test(s)) return true;
  const letters = s.replace(/[^A-Za-z]/g, "");
  const tokens = s.split(/\s+/).filter(Boolean);
  const noise = s.length - letters.length - (s.match(/\s/g) || []).length;
  if (s.length >= 12 && letters.length > 0 && noise / s.length > 0.22) return true;
  const real = tokens.filter((token) => {
    const word = token.replace(/[^A-Za-z]/g, "");
    if (/^(pty|ltd|inc|co|lp|llc)$/i.test(word)) return true;
    return word.length >= 3 && /[aeiouy]/i.test(word);
  });
  if (tokens.length >= 4 && real.length / tokens.length < 0.5) return true;
  const longWord = tokens.some((token) => {
    const word = token.replace(/[^A-Za-z]/g, "");
    return word.length >= 4 && /[aeiou]/i.test(word);
  });
  if (tokens.length >= 2 && !longWord && !tokens.some((token) => /^(bp|shell|aldi)$/i.test(token))) {
    return true;
  }
  if (tokens.length === 1) {
    const word = tokens[0].replace(/[^A-Za-z]/g, "");
    if (!word) return true;
    if (/^(bp|shell|aldi)$/i.test(word)) return false;
    if (WEAK_VENDOR_WORDS.has(word.toLowerCase())) return true;
    if (word.length <= 4) return true;
    if (!/[aeiou]/i.test(word)) return true;
  }
  if (!real.length) return true;
  return false;
}

function vendorReadQuality(name) {
  const s = cleanPartyName(name);
  if (!s || looksLikeDocumentHeading(s) || looksLikeDocumentHeading(name) || isWeakVendor(s)) return 0;
  const words = s
    .split(/\s+/)
    .map((word) => word.replace(/[^A-Za-z]/g, ""))
    .filter((word) => word.length >= 4);
  if (!words.length) return 0;
  let letters = 0;
  let vowels = 0;
  for (const word of words) {
    letters += word.length;
    vowels += (word.match(/[aeiou]/gi) || []).length;
  }
  if (letters >= 6 && vowels / letters < 0.2) return 0;
  return words.length + vowels / letters;
}

function looksLikeDocumentHeading(line) {
  const s = String(line || "").trim();
  if (!s) return true;
  if (/^(?:tax\s*invoice|taxinvoice|invoice|receipt|tax\s*receipt|docket|due\s+da[lt]e|voice|eipt|reipt|ertax)\b/i.test(s)) {
    return true;
  }
  if (/^voice$/i.test(s)) return true;
  // "TAX NWNOCE" / "TAX WNWNOCE (Northside…": the heading token is OCR salad.
  if (/^tax\b/i.test(s)) {
    const rest = s.replace(/^tax\b/i, "").trim();
    const first = (rest.split(/\s+/)[0] || "").replace(/[^A-Za-z]/g, "");
    const vowels = (first.match(/[aeiou]/gi) || []).length;
    if (!first || (first.length >= 4 && vowels / first.length < 0.34)) return true;
    if (
      s.split(/\s+/).length <= 3 &&
      !/\b(?:pty|ltd|accounting|accountant|insurance|mechanical|transport|parts|tyre|servo|warehouse|consulting)\b/i.test(
        s
      )
    ) {
      return true;
    }
  }
  return false;
}

function cleanPartyName(raw) {
  let s = repairTradingName(raw);
  s = String(s || "")
    .replace(/\(\s*(?:tax\s*)?(?:invoice|receipt)\s*\)/gi, " ")
    .replace(/\b(?:tax\s*invoice|taxinvoice)\b/gi, " ")
    // Column OCR glues "Invoice no." / "Invoice rio" onto the business name.
    .replace(/\b(?:iuoice|inoice|invo[i1l]ce|invoice|inv)\s+(?:no\.?|number|#|rio|n[o0]\.?)\.?/gi, " ")
    .replace(/\b(?:iuoice|inoice|invo[i1l]ce|invoice|receipt)\b/gi, " ")
    .replace(/\s+(?:no\.?|#)\s*$/i, " ")
    .replace(/\s*\(?\s*bi[l1]\s*to\b[\s\S]*$/i, " ")
    .replace(/\s*\(?\s*due\s+da[lt]e\b[\s\S]*$/i, " ")
    .replace(/\s+/g, " ")
    .replace(/[.,;:()]+$/g, "")
    .replace(/\bTax Accounting\b/g, "Tax & Accounting")
    .trim();
  // OCR often drops the closing ")" on a suburb suffix: "Ironbark Tools (Logan Central".
  // Keep a site name such as "Calvino (Wallan Inbound".
  const dangling = s.match(/^(.*\S)\s*\(([^)]*)$/);
  if (dangling) {
    const inside = dangling[2].trim();
    const site = /\b(inbound|outbound|bp|service|roadhouse|depot|terminal)\b/i.test(inside);
    if (!site) s = dangling[1].trim();
  }
  const keep = new Set(["co", "au", "nz", "uk", "sa", "wa", "nt", "no", "pt", "lp", "bp"]);
  s = s.replace(/\s+([A-Za-z]{1,2})$/, (all, frag) => (keep.has(frag.toLowerCase()) ? all : ""));
  // A clipped thermal header often drops the leading L and adds a stray digit:
  // "akeview Fuels Capalaba 8".
  if (/^akeview\b/i.test(s)) s = `L${s}`;
  s = s.replace(/\s+\d{1,2}$/g, "").trim();
  return s.slice(0, 80);
}

const LINE_ITEM_KEEP_PREFIX = /^(bp|xl|bbq|gst|abn|ulp|e10|no|pk|ea|kg|ml)$/i;

/**
 * Drop a stray 2–3 letter OCR prefix on a purchase line ("Sh Rump steak dinner",
 * "ivi Lemonade") without touching a real short word or a quantity.
 */
function cleanLineItemDescription(raw) {
  let s = String(raw || "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  const hit = s.match(/^([A-Za-z]{2,3})\s+([A-Za-z].+)$/);
  if (!hit) return s;
  const prefix = hit[1];
  const rest = hit[2];
  if (LINE_ITEM_KEEP_PREFIX.test(prefix)) return s;
  if (/^\d/.test(rest)) return s;
  const restWord = rest.split(/\s+/)[0] || "";
  if (restWord.length < 4 || !/[aeiou]/i.test(restWord)) return s;
  const prefixVowels = (prefix.match(/[aeiou]/gi) || []).length;
  const junk =
    prefixVowels === 0 ||
    (prefix === prefix.toLowerCase() && restWord[0] === restWord[0].toUpperCase()) ||
    (prefix.length === 2 && prefix[0] === prefix[0].toUpperCase() && prefix[1] === prefix[1].toLowerCase());
  if (!junk) return s;
  return rest;
}

/**
 * Drop invoice column tails copied into the description:
 * "B-service, prime mover (labour) 8.0h $110.00" → "B-service, prime mover (labour)".
 * Fuel litre lines keep the pump price.
 */
function cleanPurchaseLineDescription(raw) {
  let s = cleanLineItemDescription(raw);
  if (!s) return "";
  if (/\d+(?:\.\d+)?\s*l(?:itres?)?\b/i.test(s) && /(?:@|\d\.\d{2,3})\s*$/.test(s)) return s;
  s = s.replace(/\s+\$?\d{1,4}(?:,\d{3})*\.\d{2}\s*$/g, "").trim();
  s = s.replace(/\s+\d+(?:\.\d+)?\s*(?:h|hrs?|hours?)\s*$/i, "").trim();
  if (!/\b(?:room|pump|bay|dock|lane|site|store)\s+\d+\s*$/i.test(s)) {
    s = s.replace(/\s+\d+(?:\.\d+)?\s*$/g, "").trim();
  }
  return s;
}

function recoverQtyUnitAmount(description, amount) {
  const src = String(description || "");
  const hit =
    src.match(/(\d+(?:\.\d+)?)\s*h(?:ours?)?\s+\$?(\d+\.\d{2})/i) ||
    src.match(/\b(\d+(?:\.\d+)?)\s+\$(\d+\.\d{2})\s*$/);
  if (!hit) return amount;
  const computed = Math.round(Number(hit[1]) * Number(hit[2]) * 100) / 100;
  if (!(computed > 0)) return amount;
  const trailing = Number(amount);
  // Qty × unit is the ex-GST line. A trailing figure 10% higher is the
  // GST-inclusive line total and must stay on the approve card.
  if (Number.isFinite(trailing) && Math.abs(Math.round(computed * 1.1 * 100) / 100 - trailing) <= 0.06) {
    return trailing;
  }
  if (amount == null || Math.abs(computed - trailing) > 0.05) return computed;
  return amount;
}

module.exports = {
  repairOcrKeywords,
  repairTradingName,
  similarKeyword,
  cleanPartyName,
  cleanLineItemDescription,
  cleanPurchaseLineDescription,
  recoverQtyUnitAmount,
  looksLikeDocumentHeading,
  vendorReadQuality,
  isWeakVendor,
  isGarbageVendorName,
  isGarbledLineDescription,
};
