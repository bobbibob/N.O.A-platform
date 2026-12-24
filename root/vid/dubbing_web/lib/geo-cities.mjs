// Офлайн-таблица городов для geo: [id, name, country, lat, lon, tz]. Нужна, чтобы по координатам/часовому поясу
// определить город БЕЗ внешних геокодеров (разрешён только api.open-meteo.com). Портировано из Техника (geo#77).
const RAW = `moscow|Moscow|RU|55.75|37.62|Europe/Moscow
saint-petersburg|Saint Petersburg|RU|59.93|30.34|Europe/Moscow
kazan|Kazan|RU|55.79|49.12|Europe/Moscow
novosibirsk|Novosibirsk|RU|55.03|82.92|Asia/Novosibirsk
yekaterinburg|Yekaterinburg|RU|56.84|60.61|Asia/Yekaterinburg
vladivostok|Vladivostok|RU|43.12|131.89|Asia/Vladivostok
sochi|Sochi|RU|43.6|39.73|Europe/Moscow
kaliningrad|Kaliningrad|RU|54.71|20.51|Europe/Kaliningrad
minsk|Minsk|BY|53.9|27.57|Europe/Minsk
kyiv|Kyiv|UA|50.45|30.52|Europe/Kyiv
tbilisi|Tbilisi|GE|41.72|44.79|Asia/Tbilisi
yerevan|Yerevan|AM|40.18|44.51|Asia/Yerevan
baku|Baku|AZ|40.41|49.87|Asia/Baku
almaty|Almaty|KZ|43.24|76.89|Asia/Almaty
astana|Astana|KZ|51.17|71.43|Asia/Almaty
tashkent|Tashkent|UZ|41.3|69.24|Asia/Tashkent
london|London|GB|51.51|-0.13|Europe/London
edinburgh|Edinburgh|GB|55.95|-3.19|Europe/London
dublin|Dublin|IE|53.35|-6.26|Europe/Dublin
paris|Paris|FR|48.86|2.35|Europe/Paris
marseille|Marseille|FR|43.3|5.37|Europe/Paris
lyon|Lyon|FR|45.76|4.84|Europe/Paris
berlin|Berlin|DE|52.52|13.41|Europe/Berlin
munich|Munich|DE|48.14|11.58|Europe/Berlin
hamburg|Hamburg|DE|53.55|9.99|Europe/Berlin
frankfurt|Frankfurt|DE|50.11|8.68|Europe/Berlin
vienna|Vienna|AT|48.21|16.37|Europe/Vienna
zurich|Zurich|CH|47.38|8.54|Europe/Zurich
amsterdam|Amsterdam|NL|52.37|4.9|Europe/Amsterdam
brussels|Brussels|BE|50.85|4.35|Europe/Brussels
madrid|Madrid|ES|40.42|-3.7|Europe/Madrid
barcelona|Barcelona|ES|41.39|2.17|Europe/Madrid
lisbon|Lisbon|PT|38.72|-9.14|Europe/Lisbon
rome|Rome|IT|41.9|12.5|Europe/Rome
milan|Milan|IT|45.46|9.19|Europe/Rome
venice|Venice|IT|45.44|12.32|Europe/Rome
athens|Athens|GR|37.98|23.73|Europe/Athens
istanbul|Istanbul|TR|41.01|28.98|Europe/Istanbul
ankara|Ankara|TR|39.93|32.86|Europe/Istanbul
prague|Prague|CZ|50.08|14.44|Europe/Prague
warsaw|Warsaw|PL|52.23|21.01|Europe/Warsaw
budapest|Budapest|HU|47.5|19.04|Europe/Budapest
bucharest|Bucharest|RO|44.43|26.1|Europe/Bucharest
sofia|Sofia|BG|42.7|23.32|Europe/Sofia
belgrade|Belgrade|RS|44.79|20.45|Europe/Belgrade
stockholm|Stockholm|SE|59.33|18.07|Europe/Stockholm
oslo|Oslo|NO|59.91|10.75|Europe/Oslo
copenhagen|Copenhagen|DK|55.68|12.57|Europe/Copenhagen
helsinki|Helsinki|FI|60.17|24.94|Europe/Helsinki
reykjavik|Reykjavik|IS|64.15|-21.94|Atlantic/Reykjavik
riga|Riga|LV|56.95|24.11|Europe/Riga
vilnius|Vilnius|LT|54.69|25.28|Europe/Vilnius
tallinn|Tallinn|EE|59.44|24.75|Europe/Tallinn
cairo|Cairo|EG|30.04|31.24|Africa/Cairo
casablanca|Casablanca|MA|33.57|-7.59|Africa/Casablanca
lagos|Lagos|NG|6.52|3.38|Africa/Lagos
nairobi|Nairobi|KE|-1.29|36.82|Africa/Nairobi
johannesburg|Johannesburg|ZA|-26.2|28.05|Africa/Johannesburg
cape-town|Cape Town|ZA|-33.92|18.42|Africa/Johannesburg
dubai|Dubai|AE|25.2|55.27|Asia/Dubai
riyadh|Riyadh|SA|24.71|46.68|Asia/Riyadh
tel-aviv|Tel Aviv|IL|32.09|34.78|Asia/Jerusalem
tehran|Tehran|IR|35.69|51.39|Asia/Tehran
delhi|Delhi|IN|28.61|77.21|Asia/Kolkata
mumbai|Mumbai|IN|19.08|72.88|Asia/Kolkata
bangalore|Bangalore|IN|12.97|77.59|Asia/Kolkata
karachi|Karachi|PK|24.86|67.01|Asia/Karachi
dhaka|Dhaka|BD|23.81|90.41|Asia/Dhaka
bangkok|Bangkok|TH|13.76|100.5|Asia/Bangkok
singapore|Singapore|SG|1.35|103.82|Asia/Singapore
kuala-lumpur|Kuala Lumpur|MY|3.14|101.69|Asia/Kuala_Lumpur
jakarta|Jakarta|ID|-6.21|106.85|Asia/Jakarta
manila|Manila|PH|14.6|120.98|Asia/Manila
hanoi|Hanoi|VN|21.03|105.85|Asia/Bangkok
ho-chi-minh|Ho Chi Minh City|VN|10.82|106.63|Asia/Ho_Chi_Minh
hong-kong|Hong Kong|HK|22.32|114.17|Asia/Hong_Kong
shanghai|Shanghai|CN|31.23|121.47|Asia/Shanghai
beijing|Beijing|CN|39.9|116.41|Asia/Shanghai
shenzhen|Shenzhen|CN|22.54|114.06|Asia/Shanghai
taipei|Taipei|TW|25.03|121.57|Asia/Taipei
seoul|Seoul|KR|37.57|126.98|Asia/Seoul
tokyo|Tokyo|JP|35.68|139.69|Asia/Tokyo
osaka|Osaka|JP|34.69|135.5|Asia/Tokyo
sydney|Sydney|AU|-33.87|151.21|Australia/Sydney
melbourne|Melbourne|AU|-37.81|144.96|Australia/Melbourne
perth|Perth|AU|-31.95|115.86|Australia/Perth
auckland|Auckland|NZ|-36.85|174.76|Pacific/Auckland
new-york|New York|US|40.71|-74.01|America/New_York
boston|Boston|US|42.36|-71.06|America/New_York
washington|Washington|US|38.91|-77.04|America/New_York
miami|Miami|US|25.76|-80.19|America/New_York
chicago|Chicago|US|41.88|-87.63|America/Chicago
houston|Houston|US|29.76|-95.37|America/Chicago
denver|Denver|US|39.74|-104.99|America/Denver
phoenix|Phoenix|US|33.45|-112.07|America/Phoenix
los-angeles|Los Angeles|US|34.05|-118.24|America/Los_Angeles
san-francisco|San Francisco|US|37.77|-122.42|America/Los_Angeles
seattle|Seattle|US|47.61|-122.33|America/Los_Angeles
anchorage|Anchorage|US|61.22|-149.9|America/Anchorage
honolulu|Honolulu|US|21.31|-157.86|Pacific/Honolulu
toronto|Toronto|CA|43.65|-79.38|America/Toronto
montreal|Montreal|CA|45.5|-73.57|America/Toronto
vancouver|Vancouver|CA|49.28|-123.12|America/Vancouver
mexico-city|Mexico City|MX|19.43|-99.13|America/Mexico_City
havana|Havana|CU|23.11|-82.37|America/Havana
bogota|Bogota|CO|4.71|-74.07|America/Bogota
lima|Lima|PE|-12.05|-77.04|America/Lima
santiago|Santiago|CL|-33.45|-70.67|America/Santiago
buenos-aires|Buenos Aires|AR|-34.6|-58.38|America/Argentina/Buenos_Aires
sao-paulo|Sao Paulo|BR|-23.55|-46.63|America/Sao_Paulo
rio-de-janeiro|Rio de Janeiro|BR|-22.91|-43.17|America/Sao_Paulo`;
export const CITIES = RAW.split('\n').map(l => { const [id, name, country, lat, lon, tz] = l.split('|'); return { id, name, country, lat: +lat, lon: +lon, tz }; });
export const CITY_BY_ID = new Map(CITIES.map(c => [c.id, c]));
const rad = d => d * Math.PI / 180;
export function distKm(aLat, aLon, bLat, bLon) {
  const dLat = rad(bLat - aLat), dLon = rad(bLon - aLon), h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
export function nearestCity(lat, lon) {
  let best = null, bd = Infinity;
  for (const c of CITIES) { const d = distKm(lat, lon, c.lat, c.lon); if (d < bd) { bd = d; best = c; } }
  return best ? { city: best, km: Math.round(bd) } : null;
}
export function cityByTz(tz) { return CITIES.find(c => c.tz === tz) || null; }
