/** Исполняется первый самостоятельный пример из публичного tutorial. */
export function authoringTutorialExample(document) {
  const code = document.match(/```ts\r?\n([\s\S]*?)\r?\n```/)?.[1];
  if (!code || !code.includes("from '@labpics/icons/authoring'") ||
      !/\bconst\s+glyph\s*=\s*compileDesignSpec\(/.test(code)) {
    throw new Error('authoring consumer: tutorial не содержит самостоятельного public compile примера');
  }
  return code;
}
