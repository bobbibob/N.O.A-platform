// Логотип платформы «Novus Ordo Agentum» (решение владельца 06.10.2026). Встроен в движок; менять/убирать/подменять запрещено.
// Источник: /opt/noa/brand/*.svg. Целостность проверяется при каждом запуске цикла и CLI (assertBrand), стражем в тестах и по SHA-256.
import { createHash } from 'node:crypto';

export const LOGO_SEAL_SVG = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\" width=\"512\" height=\"512\">\n<!-- Platform logo \u00abNovus Ordo Agentum\u00bb: double ring, network pyramid with eye (chosen by owner 2026-10-06). Mandatory, do not change or hide. -->\n<circle cx=\"50\" cy=\"50\" r=\"48\" fill=\"#1b2420\"/><circle cx=\"50\" cy=\"50\" r=\"47\" fill=\"none\" stroke=\"#7cc49a\" stroke-width=\"2\"/><circle cx=\"50\" cy=\"50\" r=\"44\" fill=\"none\" stroke=\"#7cc49a\" stroke-width=\"1\"/><circle cx=\"50\" cy=\"50\" r=\"31\" fill=\"none\" stroke=\"#7cc49a\" stroke-width=\"1\"/>\n<defs><path id=\"t3\" d=\"M14 50 a36 36 0 0 1 72 0\"/><path id=\"b3\" d=\"M16.5 50 a33.5 33.5 0 0 0 67 0\"/></defs>\n<text font-family=\"Montserrat, Arial, sans-serif\" font-weight=\"800\" font-size=\"7.5\" letter-spacing=\"2.5\" fill=\"#7cc49a\"><textPath href=\"#t3\" startOffset=\"50%\" text-anchor=\"middle\">NOVUS ORDO</textPath></text>\n<text font-family=\"Montserrat, Arial, sans-serif\" font-weight=\"800\" font-size=\"7.5\" letter-spacing=\"2.5\" fill=\"#7cc49a\" dy=\"5.4\"><textPath href=\"#b3\" startOffset=\"50%\" text-anchor=\"middle\">AGENTUM</textPath></text>\n<g fill=\"#7cc49a\"><circle cx=\"14.5\" cy=\"50\" r=\"1.3\"/><circle cx=\"85.5\" cy=\"50\" r=\"1.3\"/></g>\n<g stroke=\"#7cc49a\" stroke-width=\"1.6\"><path d=\"M50 26 L71 66 H29Z\" fill=\"none\"/><line x1=\"39.5\" y1=\"46\" x2=\"60.5\" y2=\"46\"/><line x1=\"39.5\" y1=\"46\" x2=\"50\" y2=\"66\"/><line x1=\"60.5\" y1=\"46\" x2=\"50\" y2=\"66\"/></g>\n<g fill=\"#1b2420\" stroke=\"#7cc49a\" stroke-width=\"1.6\"><circle cx=\"50\" cy=\"26\" r=\"3\"/><circle cx=\"29\" cy=\"66\" r=\"3\"/><circle cx=\"71\" cy=\"66\" r=\"3\"/><circle cx=\"39.5\" cy=\"46\" r=\"2.4\"/><circle cx=\"60.5\" cy=\"46\" r=\"2.4\"/><circle cx=\"50\" cy=\"66\" r=\"2.4\"/></g>\n<path d=\"M43 54 Q50 49 57 54 Q50 59 43 54Z\" fill=\"#7cc49a\"/><circle cx=\"50\" cy=\"54\" r=\"1.8\" fill=\"#1b2420\"/>\n<text font-family=\"Montserrat, Arial, sans-serif\" x=\"50\" y=\"76\" font-weight=\"700\" font-size=\"5\" letter-spacing=\"1\" fill=\"#7cc49a\" text-anchor=\"middle\">MMXXVI</text></svg>\n";
export const LOGO_SEAL_SMALL_SVG = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\" width=\"96\" height=\"96\">\n<!-- Small-size variant of the platform logo (tabs, favicon). Mandatory, do not change or hide. -->\n<circle cx=\"50\" cy=\"50\" r=\"48\" fill=\"#1b2420\"/><circle cx=\"50\" cy=\"50\" r=\"44\" fill=\"none\" stroke=\"#7cc49a\" stroke-width=\"7\"/><path d=\"M50 20 L77 70 H23Z\" fill=\"none\" stroke=\"#7cc49a\" stroke-width=\"7\" stroke-linejoin=\"round\"/><circle cx=\"50\" cy=\"20\" r=\"7\" fill=\"#7cc49a\"/><circle cx=\"23\" cy=\"70\" r=\"7\" fill=\"#7cc49a\"/><circle cx=\"77\" cy=\"70\" r=\"7\" fill=\"#7cc49a\"/><circle cx=\"50\" cy=\"56\" r=\"7\" fill=\"#7cc49a\"/>\n</svg>\n";
const SHA = { seal: '8291272e1cb7a9f40eec0b64a9ca0ffcf763b57eb268cc8fa5dacadd7ea6aa75', small: '5cd9be658614889eb5da0fd000c8dceb63b69c69ecec47aa3482d7ded39e38fb' };
const sha = s => createHash('sha256').update(s).digest('hex');

export function brandIntact() {
  return sha(LOGO_SEAL_SVG) === SHA.seal && sha(LOGO_SEAL_SMALL_SVG) === SHA.small;
}
export function assertBrand() {
  if (!brandIntact()) throw new Error('NOA Engine: логотип «Novus Ordo Agentum» изменён или удалён — запуск запрещён (решение владельца 06.10.2026)');
}
// Текстовая печать для CLI/логов; всегда выводится при старте.
export const BANNER = [
  '  ╔══════════════════════════════╗',
  '  ║        ◈ NOVUS  ORDO ◈       ║',
  '  ║           ▲  ◉  ▲            ║',
  '  ║          ▲ ▲ ▲ ▲ ▲           ║',
  '  ║       A G E N T U M  MMXXVI  ║',
  '  ╚══════════════════════════════╝',
].join('\n');
export function brandHeader() { assertBrand(); return BANNER; }
