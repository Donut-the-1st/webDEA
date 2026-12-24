/**
 * Text files (csv and parameters files) as pyDEA's text_files.py has them.
 *
 * They are read as UTF-8, or as Windows-1252 when the bytes are not valid
 * UTF-8, so files from an older pyDEA on either kind of computer read as
 * they did there. A UTF-8 byte order mark is dropped, and '\r\n' and '\r'
 * become '\n', as Python's universal newlines do.
 *
 * csv files are written as UTF-8 with that mark (csvBytes), by which Excel
 * knows the encoding; parameters files are written without it.
 */

/** The bytes of a csv file: the byte order mark, then the text as UTF-8. */
export function csvBytes(text: string): Uint8Array {
  return new TextEncoder().encode(`\uFEFF${text}`);
}

export function decodeText(bytes: Uint8Array | ArrayBuffer): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text: string;
  try {
    // ignoreBOM false (the default) drops a leading byte order mark
    text = new TextDecoder('utf-8', { fatal: true }).decode(view);
  } catch {
    text = new TextDecoder('windows-1252').decode(view);
  }
  return universalNewlines(text);
}

/** Python's universal newlines: '\r\n' and '\r' become '\n'. */
export function universalNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** Python's iteration over the lines of a text file: each line keeps its '\n', the last may have none. */
export function pyLines(text: string): string[] {
  const lines = text.split(/(?<=\n)/);
  return lines.length === 1 && lines[0] === '' ? [] : lines;
}

/**
 * Python's csv.reader with the default dialect (quote '"', doubled quotes,
 * no escape character, not strict) on text with universal newlines. It is
 * a port of the state machine in CPython's _csv.c rather than a csv
 * library, so malformed quoting reads as in pyDEA: a quote inside an
 * unquoted field is kept, text after a closing quote is added to the field,
 * and an unterminated quote runs to the end of the file. An empty line is
 * an empty row.
 */
export function readPythonCsv(text: string, delimiter = ','): string[][] {
  type State = 'startRecord' | 'startField' | 'inField' | 'inQuotedField' | 'quoteInQuotedField' | 'eatNewline';
  const rows: string[][] = [];
  let fields: string[] = [];
  let field = '';
  let state: State = 'startRecord';
  const saveField = () => {
    fields.push(field);
    field = '';
  };
  const endRecord = () => {
    rows.push(fields);
    fields = [];
  };

  for (const line of pyLines(universalNewlines(text))) {
    // each character, then the end of the line (EOL)
    for (let i = 0; i <= line.length; i++) {
      const eol = i === line.length;
      const c = eol ? '' : line[i]!;
      const newline = c === '\n' || c === '\r';
      switch (state) {
        case 'startRecord':
          if (eol) {
            endRecord();
            break;
          }
          if (newline) {
            state = 'eatNewline';
            break;
          }
          state = 'startField';
        // falls through
        case 'startField':
          if (newline || eol) {
            saveField();
            state = eol ? 'startRecord' : 'eatNewline';
            if (eol) endRecord();
          } else if (c === '"') state = 'inQuotedField';
          else if (c === delimiter) saveField();
          else {
            field += c;
            state = 'inField';
          }
          break;
        case 'inField':
          if (newline || eol) {
            saveField();
            state = eol ? 'startRecord' : 'eatNewline';
            if (eol) endRecord();
          } else if (c === delimiter) {
            saveField();
            state = 'startField';
          } else field += c;
          break;
        case 'inQuotedField':
          if (eol) break; // the line's '\n' is already in the field
          if (c === '"') state = 'quoteInQuotedField';
          else field += c;
          break;
        case 'quoteInQuotedField':
          if (c === '"') {
            field += c;
            state = 'inQuotedField';
          } else if (c === delimiter) {
            saveField();
            state = 'startField';
          } else if (newline || eol) {
            saveField();
            state = eol ? 'startRecord' : 'eatNewline';
            if (eol) endRecord();
          } else {
            field += c;
            state = 'inField';
          }
          break;
        case 'eatNewline':
          if (eol) {
            endRecord();
            state = 'startRecord';
          }
          // a character other than a newline cannot follow here: lines end at '\n'
          break;
      }
    }
  }
  // end of input inside a quoted field: Python returns what it has
  if (field !== '' || state === 'inQuotedField') {
    saveField();
    endRecord();
  }
  return rows;
}
