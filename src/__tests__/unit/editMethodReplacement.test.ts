import { SourceHandlers } from '../../handlers/SourceHandlers';

/**
 * abap_edit_method must write new_string verbatim. String.prototype.replace treats `$'`, `$&`,
 * `` $` `` and `$$` in a string replacement as substitution patterns, so ABAP such as '$' or
 * '$$' used to be rewritten before it reached SAP.
 */
function fakeClient(mainSource: string) {
  const written: string[] = [];
  const client = {
    getObjectSource: jest.fn(async () => mainSource),
    syntaxCheck: jest.fn(async () => []),
    lock: jest.fn(async () => ({ LOCK_HANDLE: 'H', CORRNR: '', IS_LOCAL: 'X' })),
    setObjectSource: jest.fn(async (_url: string, source: string) => { written.push(source); }),
    unLock: jest.fn(async () => undefined),
  };
  return { client, written };
}

async function editMethod(mainSource: string, args: Record<string, any>): Promise<string> {
  const { client, written } = fakeClient(mainSource);
  const handler = new SourceHandlers(client as any);
  await handler.validateAndHandle('abap_edit_method', { name: 'ZCL_PRICE', method: 'GET_SYMBOL', ...args });
  expect(written).toHaveLength(1);
  return written[0];
}

const source = [
  'CLASS zcl_price IMPLEMENTATION.',
  '  METHOD get_symbol.',
  "    rv_symbol = 'EUR'.",
  '  ENDMETHOD.',
  '  METHOD other.',
  '    rv = 1.',
  '  ENDMETHOD.',
  'ENDCLASS.',
].join('\n');

describe('abap_edit_method writes new_string literally', () => {
  it.each([
    ["$' (a literal ending in a dollar sign)", "rv_symbol = '$'."],
    ["$' inside a longer literal", "rv_symbol = 'US$'."],
    ['$$', "rv_symbol = '$$'."],
    ['$&', "rv_symbol = '$&'."],
    ['$`', "rv_symbol = '$`'."],
  ])('keeps %s intact', async (_label, newString) => {
    const out = await editMethod(source, { old_string: "rv_symbol = 'EUR'.", new_string: newString });
    expect(out).toBe(source.replace("rv_symbol = 'EUR'.", () => newString));
    expect(out).toContain(`    ${newString}\n  ENDMETHOD.\n  METHOD other.`);
  });

  it('keeps a dollar sign intact when the match was found ignoring indentation', async () => {
    const out = await editMethod(source.replace("    rv_symbol = 'EUR'.", "    rv_symbol = 'EUR'.\n    RETURN."), {
      old_string: "rv_symbol = 'EUR'.\nRETURN.",
      new_string: "  rv_symbol = '$'.\n    RETURN.",
    });
    expect(out).toContain("  METHOD get_symbol.\n  rv_symbol = '$'.\n    RETURN.\n  ENDMETHOD.");
  });

  it('keeps a dollar sign intact with replace_all', async () => {
    const twice = source.replace("    rv_symbol = 'EUR'.", "    rv_symbol = 'EUR'.\n    rv_symbol = 'EUR'.");
    const out = await editMethod(twice, { old_string: "'EUR'", new_string: "'$'", replace_all: true });
    expect(out).toContain("    rv_symbol = '$'.\n    rv_symbol = '$'.\n  ENDMETHOD.");
  });

  it('restores CRLF line endings around a dollar-sign replacement', async () => {
    const crlf = source.replace(/\n/g, '\r\n');
    const out = await editMethod(crlf, { old_string: "rv_symbol = 'EUR'.", new_string: "rv_symbol = '$'." });
    expect(out).toBe(crlf.replace("rv_symbol = 'EUR'.", () => "rv_symbol = '$'."));
  });

  it('still replaces plain text unchanged', async () => {
    const out = await editMethod(source, { old_string: "'EUR'", new_string: "'GBP'" });
    expect(out).toBe(source.replace("'EUR'", "'GBP'"));
  });
});
