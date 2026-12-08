/**
 * How the native shell asked this runtime to start, for the few screens that
 * read it once when they first mount. Only the screenshot script sets these.
 */
export const launchOptions = {
  /** Today opens with its calendar down, so the open calendar can be captured. */
  calendarOpen: false,
};
