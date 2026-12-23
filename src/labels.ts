export function cleanDynmapLabel(str: string): string {
  if (!str) return "";
  let s = str;
  // If there is .toptip, extract only the substring before .toptip
  if (/\.toptip/i.test(s)) {
    s = s.split(/\.toptip/i)[0];
  } else if (/class=["']?[^"']*toptip/i.test(s)) {
    s = s.split(/<[^>]*toptip/i)[0];
  }
  let clean = s.replace(/<[^>]*>/g, "").replace(/&[0-9a-fk-or](?![a-z]+;)/gi, "").replace(/§[0-9a-fk-or]/gi, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();

  // If clean became empty because the label was originally inside tags or started with .toptip
  if (!clean) {
    clean = str.replace(/<[^>]*>/g, "").replace(/&[0-9a-fk-or](?![a-z]+;)/gi, "").replace(/§[0-9a-fk-or]/gi, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\.toptip/gi, "").trim();
  }
  return clean;
}
