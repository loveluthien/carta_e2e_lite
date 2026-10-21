import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 125 rows cross both the initial 50-row preview and subsequent 50-row chunks.
const original = readFileSync(
    new URL('../catalogs/catalog-sky.vot', import.meta.url),
    'utf8',
);
const rows = Array.from(
    { length: 125 },
    (_, index) =>
        `<TR><TD>Source-${index}</TD><TD>180.001</TD><TD>-30.001</TD><TD>${index + 1}</TD><TD>4</TD></TR>`,
).join('\n');
writeFileSync(
    fileURLToPath(new URL('workspace-stream.vot', import.meta.url)),
    original.replace(
        /<TABLEDATA>[\s\S]*?<\/TABLEDATA>/,
        `<TABLEDATA>\n${rows}\n</TABLEDATA>`,
    ),
);
