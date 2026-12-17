/** 配布物のパスはPOSIX相対パスに限定し、Windowsでも別の場所を指させない。 */
export function assertBundleFilePath(path: string): void {
  if (typeof path !== 'string' || !path || path.includes('\\') || path.includes('\0') ||
      path.split('/').some(part => !part || part === '.' || part === '..' ||
        /^[A-Za-z]:/.test(part) || /[. ]$/.test(part))) {
    throw new Error('Invalid bundle file path');
  }
}
