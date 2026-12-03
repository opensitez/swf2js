/**
 * @fileoverview Logger — wraps process.stdout/stderr, respects --verbose and --warn-unknown flags.
 */

export class Logger {
  /**
   * @param {{ verbose?: boolean, warnUnknown?: boolean }} opts
   */
  constructor(opts = {}) {
    this.verbose = opts.verbose ?? false;
    this.warnUnknown = opts.warnUnknown ?? false;
  }

  /** @param {string} msg */
  info(msg) {
    process.stdout.write(msg + '\n');
  }

  /**
   * Prints when --warn-unknown or --verbose is active.
   * @param {string} msg
   */
  warn(msg) {
    if (this.warnUnknown || this.verbose) {
      process.stderr.write('[warn] ' + msg + '\n');
    }
  }

  /** Always prints to stderr regardless of flags. @param {string} msg */
  error(msg) {
    process.stderr.write('[error] ' + msg + '\n');
  }

  /** Only prints when --verbose is active. @param {string} msg */
  verboseLog(msg) {
    if (this.verbose) {
      process.stdout.write('[verbose] ' + msg + '\n');
    }
  }
}
