/**
 * The legal drafts as Word files for the lawyer (ADR-0075): node scripts/legal-docx.mjs
 * Written to legal-word/ (not in Git): the texts themselves are in apps/web/src/legal and
 * docs/legal-drafts.
 */
import { strToU8, zipSync } from 'fflate';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { DATA_PROCESSING } from '../apps/web/src/legal/data-processing.ts';
import { parseLegal } from '../apps/web/src/legal/markup.ts';
import { PRIVACY } from '../apps/web/src/legal/privacy.ts';
import { TERMS } from '../apps/web/src/legal/terms.ts';

const md = (f) => readFileSync(new URL(`../docs/${f}`, import.meta.url), 'utf8');
/** Runbooks are ordinary Markdown: their headings and lists are given a line of their own. */
const plain = (s) =>
  s
    .replace(/^(#+ .+)$/gm, '\n$1\n')
    .replace(/^\d+\. /gm, '- ')
    .replaceAll('`', '');

const FILES = {
  '0-vaprosi-kam-yurista': md('legal-drafts/questions.md'),
  '1-obshti-usloviya': TERMS,
  '2-poveritelnost': PRIVACY,
  '3-dogovor-lichni-danni': DATA_PROCESSING,
  '4-registar-obrabotvaniya': md('legal-drafts/register.md'),
  '5-proverka-samolichnost': plain(md('runbooks/identity-check.md')),
};

const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const run = (s) => {
  const props =
    s.kind === 'bold' ? '<w:b/>' : s.kind === 'blank' ? '<w:highlight w:val="yellow"/>' : '';
  const text = s.kind === 'blank' ? `[${s.text}]` : s.text;
  return `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
};
const p = (spans, style = '') =>
  `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}</w:pPr>${spans.map(run).join('')}</w:p>`;

const EDGE = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
  .map((e) => `<w:${e} w:val="single" w:sz="4" w:space="0" w:color="999999"/>`)
  .join('');

function table(b, width) {
  const narrow = b.head[0]?.[0]?.text === '№' ? 600 : 0;
  const rest = Math.floor((width - narrow) / (b.head.length - (narrow ? 1 : 0)));
  const widths = b.head.map((_, i) => (narrow && i === 0 ? narrow : rest));
  const cell = (spans, head, w) =>
    `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${head ? '<w:shd w:val="clear" w:color="auto" w:fill="EEEEEE"/>' : ''}</w:tcPr>${p(
      head ? spans.map((s) => (s.kind === 'text' ? { ...s, kind: 'bold' } : s)) : spans,
      'Cell',
    )}</w:tc>`;
  const row = (cells, head) =>
    `<w:tr><w:trPr><w:cantSplit/>${head ? '<w:tblHeader/>' : ''}</w:trPr>${cells.map((c, i) => cell(c, head, widths[i])).join('')}</w:tr>`;
  return `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/><w:tblBorders>${EDGE}</w:tblBorders><w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${row(b.head, true)}${b.rows.map((r) => row(r, false)).join('')}</w:tbl>${p([])}`;
}

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const style = (id, name, ppr, rpr) =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`;
const STYLES = `${XML}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:lang w:val="bg-BG"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="120"/></w:pPr></w:style>${style('Title', 'Title', '<w:spacing w:after="240"/>', '<w:b/><w:sz w:val="36"/>')}${style('Heading1', 'heading 1', '<w:keepNext/><w:spacing w:before="280" w:after="120"/><w:outlineLvl w:val="0"/>', '<w:b/><w:sz w:val="26"/>')}${style('Bullet', 'List Bullet', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:spacing w:after="60"/>', '')}${style('Cell', 'Cell', '<w:spacing w:after="0"/>', '<w:sz w:val="18"/>')}${style('Draft', 'Draft', '<w:spacing w:after="240"/>', '<w:i/><w:color w:val="9C2A00"/>')}</w:styles>`;
const NUMBERING = `${XML}<w:numbering ${NS}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:pPr><w:ind w:left="425" w:hanging="283"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

function docx(source) {
  const blocks = parseLegal(source);
  // A table of many columns needs the page on its side.
  const wide = blocks.some((b) => b.kind === 'table' && b.head.length > 5);
  const [pw, ph] = wide ? [16838, 11906] : [11906, 16838];
  const body = blocks
    .map((b) => {
      if (b.kind === 'table') return table(b, pw - 2 * 1134);
      if (b.kind === 'list') return b.items.map((i) => p(i, 'Bullet')).join('');
      const note = [{ kind: 'text', text: 'Чернова за преглед от юрист. Не е в сила.' }];
      if (b.kind === 'title') return p(b.spans, 'Title') + p(note, 'Draft');
      return p(b.spans, b.kind === 'heading' ? 'Heading1' : '');
    })
    .join('');
  return zipSync({
    '[Content_Types].xml': strToU8(
      `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${WML}.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="${WML}.numbering+xml"/></Types>`,
    ),
    '_rels/.rels': strToU8(
      `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    ),
    'word/_rels/document.xml.rels': strToU8(
      `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${REL}/numbering" Target="numbering.xml"/></Relationships>`,
    ),
    'word/styles.xml': strToU8(STYLES),
    'word/numbering.xml': strToU8(NUMBERING),
    'word/document.xml': strToU8(
      `${XML}<w:document ${NS}><w:body>${body}<w:sectPr><w:pgSz w:w="${pw}" w:h="${ph}"${wide ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`,
    ),
  });
}

mkdirSync('legal-word', { recursive: true });
for (const [name, source] of Object.entries(FILES)) {
  writeFileSync(`legal-word/${name}.docx`, docx(source));
  console.log(`legal-word/${name}.docx`);
}
