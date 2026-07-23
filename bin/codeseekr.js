#!/usr/bin/env node
import { createRequire as __createRequire } from 'node:module';
if (typeof globalThis.require === 'undefined') globalThis.require = __createRequire(import.meta.url);
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
  get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
}) : x)(function(x) {
  if (typeof require !== "undefined") return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});
var __commonJS = (cb, mod) => function __require2() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// node_modules/commander/lib/error.js
var require_error = __commonJS({
  "node_modules/commander/lib/error.js"(exports) {
    var CommanderError2 = class extends Error {
      /**
       * Constructs the CommanderError class
       * @param {number} exitCode suggested exit code which could be used with process.exit
       * @param {string} code an id string representing the error
       * @param {string} message human-readable description of the error
       */
      constructor(exitCode, code, message) {
        super(message);
        Error.captureStackTrace(this, this.constructor);
        this.name = this.constructor.name;
        this.code = code;
        this.exitCode = exitCode;
        this.nestedError = void 0;
      }
    };
    var InvalidArgumentError2 = class extends CommanderError2 {
      /**
       * Constructs the InvalidArgumentError class
       * @param {string} [message] explanation of why argument is invalid
       */
      constructor(message) {
        super(1, "commander.invalidArgument", message);
        Error.captureStackTrace(this, this.constructor);
        this.name = this.constructor.name;
      }
    };
    exports.CommanderError = CommanderError2;
    exports.InvalidArgumentError = InvalidArgumentError2;
  }
});

// node_modules/commander/lib/argument.js
var require_argument = __commonJS({
  "node_modules/commander/lib/argument.js"(exports) {
    var { InvalidArgumentError: InvalidArgumentError2 } = require_error();
    var Argument2 = class {
      /**
       * Initialize a new command argument with the given name and description.
       * The default is that the argument is required, and you can explicitly
       * indicate this with <> around the name. Put [] around the name for an optional argument.
       *
       * @param {string} name
       * @param {string} [description]
       */
      constructor(name, description) {
        this.description = description || "";
        this.variadic = false;
        this.parseArg = void 0;
        this.defaultValue = void 0;
        this.defaultValueDescription = void 0;
        this.argChoices = void 0;
        switch (name[0]) {
          case "<":
            this.required = true;
            this._name = name.slice(1, -1);
            break;
          case "[":
            this.required = false;
            this._name = name.slice(1, -1);
            break;
          default:
            this.required = true;
            this._name = name;
            break;
        }
        if (this._name.length > 3 && this._name.slice(-3) === "...") {
          this.variadic = true;
          this._name = this._name.slice(0, -3);
        }
      }
      /**
       * Return argument name.
       *
       * @return {string}
       */
      name() {
        return this._name;
      }
      /**
       * @package
       */
      _concatValue(value, previous) {
        if (previous === this.defaultValue || !Array.isArray(previous)) {
          return [value];
        }
        return previous.concat(value);
      }
      /**
       * Set the default value, and optionally supply the description to be displayed in the help.
       *
       * @param {*} value
       * @param {string} [description]
       * @return {Argument}
       */
      default(value, description) {
        this.defaultValue = value;
        this.defaultValueDescription = description;
        return this;
      }
      /**
       * Set the custom handler for processing CLI command arguments into argument values.
       *
       * @param {Function} [fn]
       * @return {Argument}
       */
      argParser(fn) {
        this.parseArg = fn;
        return this;
      }
      /**
       * Only allow argument value to be one of choices.
       *
       * @param {string[]} values
       * @return {Argument}
       */
      choices(values) {
        this.argChoices = values.slice();
        this.parseArg = (arg, previous) => {
          if (!this.argChoices.includes(arg)) {
            throw new InvalidArgumentError2(
              `Allowed choices are ${this.argChoices.join(", ")}.`
            );
          }
          if (this.variadic) {
            return this._concatValue(arg, previous);
          }
          return arg;
        };
        return this;
      }
      /**
       * Make argument required.
       *
       * @returns {Argument}
       */
      argRequired() {
        this.required = true;
        return this;
      }
      /**
       * Make argument optional.
       *
       * @returns {Argument}
       */
      argOptional() {
        this.required = false;
        return this;
      }
    };
    function humanReadableArgName(arg) {
      const nameOutput = arg.name() + (arg.variadic === true ? "..." : "");
      return arg.required ? "<" + nameOutput + ">" : "[" + nameOutput + "]";
    }
    exports.Argument = Argument2;
    exports.humanReadableArgName = humanReadableArgName;
  }
});

// node_modules/commander/lib/help.js
var require_help = __commonJS({
  "node_modules/commander/lib/help.js"(exports) {
    var { humanReadableArgName } = require_argument();
    var Help2 = class {
      constructor() {
        this.helpWidth = void 0;
        this.sortSubcommands = false;
        this.sortOptions = false;
        this.showGlobalOptions = false;
      }
      /**
       * Get an array of the visible subcommands. Includes a placeholder for the implicit help command, if there is one.
       *
       * @param {Command} cmd
       * @returns {Command[]}
       */
      visibleCommands(cmd) {
        const visibleCommands = cmd.commands.filter((cmd2) => !cmd2._hidden);
        const helpCommand = cmd._getHelpCommand();
        if (helpCommand && !helpCommand._hidden) {
          visibleCommands.push(helpCommand);
        }
        if (this.sortSubcommands) {
          visibleCommands.sort((a, b) => {
            return a.name().localeCompare(b.name());
          });
        }
        return visibleCommands;
      }
      /**
       * Compare options for sort.
       *
       * @param {Option} a
       * @param {Option} b
       * @returns {number}
       */
      compareOptions(a, b) {
        const getSortKey = (option) => {
          return option.short ? option.short.replace(/^-/, "") : option.long.replace(/^--/, "");
        };
        return getSortKey(a).localeCompare(getSortKey(b));
      }
      /**
       * Get an array of the visible options. Includes a placeholder for the implicit help option, if there is one.
       *
       * @param {Command} cmd
       * @returns {Option[]}
       */
      visibleOptions(cmd) {
        const visibleOptions = cmd.options.filter((option) => !option.hidden);
        const helpOption = cmd._getHelpOption();
        if (helpOption && !helpOption.hidden) {
          const removeShort = helpOption.short && cmd._findOption(helpOption.short);
          const removeLong = helpOption.long && cmd._findOption(helpOption.long);
          if (!removeShort && !removeLong) {
            visibleOptions.push(helpOption);
          } else if (helpOption.long && !removeLong) {
            visibleOptions.push(
              cmd.createOption(helpOption.long, helpOption.description)
            );
          } else if (helpOption.short && !removeShort) {
            visibleOptions.push(
              cmd.createOption(helpOption.short, helpOption.description)
            );
          }
        }
        if (this.sortOptions) {
          visibleOptions.sort(this.compareOptions);
        }
        return visibleOptions;
      }
      /**
       * Get an array of the visible global options. (Not including help.)
       *
       * @param {Command} cmd
       * @returns {Option[]}
       */
      visibleGlobalOptions(cmd) {
        if (!this.showGlobalOptions) return [];
        const globalOptions = [];
        for (let ancestorCmd = cmd.parent; ancestorCmd; ancestorCmd = ancestorCmd.parent) {
          const visibleOptions = ancestorCmd.options.filter(
            (option) => !option.hidden
          );
          globalOptions.push(...visibleOptions);
        }
        if (this.sortOptions) {
          globalOptions.sort(this.compareOptions);
        }
        return globalOptions;
      }
      /**
       * Get an array of the arguments if any have a description.
       *
       * @param {Command} cmd
       * @returns {Argument[]}
       */
      visibleArguments(cmd) {
        if (cmd._argsDescription) {
          cmd.registeredArguments.forEach((argument) => {
            argument.description = argument.description || cmd._argsDescription[argument.name()] || "";
          });
        }
        if (cmd.registeredArguments.find((argument) => argument.description)) {
          return cmd.registeredArguments;
        }
        return [];
      }
      /**
       * Get the command term to show in the list of subcommands.
       *
       * @param {Command} cmd
       * @returns {string}
       */
      subcommandTerm(cmd) {
        const args = cmd.registeredArguments.map((arg) => humanReadableArgName(arg)).join(" ");
        return cmd._name + (cmd._aliases[0] ? "|" + cmd._aliases[0] : "") + (cmd.options.length ? " [options]" : "") + // simplistic check for non-help option
        (args ? " " + args : "");
      }
      /**
       * Get the option term to show in the list of options.
       *
       * @param {Option} option
       * @returns {string}
       */
      optionTerm(option) {
        return option.flags;
      }
      /**
       * Get the argument term to show in the list of arguments.
       *
       * @param {Argument} argument
       * @returns {string}
       */
      argumentTerm(argument) {
        return argument.name();
      }
      /**
       * Get the longest command term length.
       *
       * @param {Command} cmd
       * @param {Help} helper
       * @returns {number}
       */
      longestSubcommandTermLength(cmd, helper) {
        return helper.visibleCommands(cmd).reduce((max, command) => {
          return Math.max(max, helper.subcommandTerm(command).length);
        }, 0);
      }
      /**
       * Get the longest option term length.
       *
       * @param {Command} cmd
       * @param {Help} helper
       * @returns {number}
       */
      longestOptionTermLength(cmd, helper) {
        return helper.visibleOptions(cmd).reduce((max, option) => {
          return Math.max(max, helper.optionTerm(option).length);
        }, 0);
      }
      /**
       * Get the longest global option term length.
       *
       * @param {Command} cmd
       * @param {Help} helper
       * @returns {number}
       */
      longestGlobalOptionTermLength(cmd, helper) {
        return helper.visibleGlobalOptions(cmd).reduce((max, option) => {
          return Math.max(max, helper.optionTerm(option).length);
        }, 0);
      }
      /**
       * Get the longest argument term length.
       *
       * @param {Command} cmd
       * @param {Help} helper
       * @returns {number}
       */
      longestArgumentTermLength(cmd, helper) {
        return helper.visibleArguments(cmd).reduce((max, argument) => {
          return Math.max(max, helper.argumentTerm(argument).length);
        }, 0);
      }
      /**
       * Get the command usage to be displayed at the top of the built-in help.
       *
       * @param {Command} cmd
       * @returns {string}
       */
      commandUsage(cmd) {
        let cmdName = cmd._name;
        if (cmd._aliases[0]) {
          cmdName = cmdName + "|" + cmd._aliases[0];
        }
        let ancestorCmdNames = "";
        for (let ancestorCmd = cmd.parent; ancestorCmd; ancestorCmd = ancestorCmd.parent) {
          ancestorCmdNames = ancestorCmd.name() + " " + ancestorCmdNames;
        }
        return ancestorCmdNames + cmdName + " " + cmd.usage();
      }
      /**
       * Get the description for the command.
       *
       * @param {Command} cmd
       * @returns {string}
       */
      commandDescription(cmd) {
        return cmd.description();
      }
      /**
       * Get the subcommand summary to show in the list of subcommands.
       * (Fallback to description for backwards compatibility.)
       *
       * @param {Command} cmd
       * @returns {string}
       */
      subcommandDescription(cmd) {
        return cmd.summary() || cmd.description();
      }
      /**
       * Get the option description to show in the list of options.
       *
       * @param {Option} option
       * @return {string}
       */
      optionDescription(option) {
        const extraInfo = [];
        if (option.argChoices) {
          extraInfo.push(
            // use stringify to match the display of the default value
            `choices: ${option.argChoices.map((choice) => JSON.stringify(choice)).join(", ")}`
          );
        }
        if (option.defaultValue !== void 0) {
          const showDefault = option.required || option.optional || option.isBoolean() && typeof option.defaultValue === "boolean";
          if (showDefault) {
            extraInfo.push(
              `default: ${option.defaultValueDescription || JSON.stringify(option.defaultValue)}`
            );
          }
        }
        if (option.presetArg !== void 0 && option.optional) {
          extraInfo.push(`preset: ${JSON.stringify(option.presetArg)}`);
        }
        if (option.envVar !== void 0) {
          extraInfo.push(`env: ${option.envVar}`);
        }
        if (extraInfo.length > 0) {
          return `${option.description} (${extraInfo.join(", ")})`;
        }
        return option.description;
      }
      /**
       * Get the argument description to show in the list of arguments.
       *
       * @param {Argument} argument
       * @return {string}
       */
      argumentDescription(argument) {
        const extraInfo = [];
        if (argument.argChoices) {
          extraInfo.push(
            // use stringify to match the display of the default value
            `choices: ${argument.argChoices.map((choice) => JSON.stringify(choice)).join(", ")}`
          );
        }
        if (argument.defaultValue !== void 0) {
          extraInfo.push(
            `default: ${argument.defaultValueDescription || JSON.stringify(argument.defaultValue)}`
          );
        }
        if (extraInfo.length > 0) {
          const extraDescripton = `(${extraInfo.join(", ")})`;
          if (argument.description) {
            return `${argument.description} ${extraDescripton}`;
          }
          return extraDescripton;
        }
        return argument.description;
      }
      /**
       * Generate the built-in help text.
       *
       * @param {Command} cmd
       * @param {Help} helper
       * @returns {string}
       */
      formatHelp(cmd, helper) {
        const termWidth = helper.padWidth(cmd, helper);
        const helpWidth = helper.helpWidth || 80;
        const itemIndentWidth = 2;
        const itemSeparatorWidth = 2;
        function formatItem(term, description) {
          if (description) {
            const fullText = `${term.padEnd(termWidth + itemSeparatorWidth)}${description}`;
            return helper.wrap(
              fullText,
              helpWidth - itemIndentWidth,
              termWidth + itemSeparatorWidth
            );
          }
          return term;
        }
        function formatList(textArray) {
          return textArray.join("\n").replace(/^/gm, " ".repeat(itemIndentWidth));
        }
        let output = [`Usage: ${helper.commandUsage(cmd)}`, ""];
        const commandDescription = helper.commandDescription(cmd);
        if (commandDescription.length > 0) {
          output = output.concat([
            helper.wrap(commandDescription, helpWidth, 0),
            ""
          ]);
        }
        const argumentList = helper.visibleArguments(cmd).map((argument) => {
          return formatItem(
            helper.argumentTerm(argument),
            helper.argumentDescription(argument)
          );
        });
        if (argumentList.length > 0) {
          output = output.concat(["Arguments:", formatList(argumentList), ""]);
        }
        const optionList = helper.visibleOptions(cmd).map((option) => {
          return formatItem(
            helper.optionTerm(option),
            helper.optionDescription(option)
          );
        });
        if (optionList.length > 0) {
          output = output.concat(["Options:", formatList(optionList), ""]);
        }
        if (this.showGlobalOptions) {
          const globalOptionList = helper.visibleGlobalOptions(cmd).map((option) => {
            return formatItem(
              helper.optionTerm(option),
              helper.optionDescription(option)
            );
          });
          if (globalOptionList.length > 0) {
            output = output.concat([
              "Global Options:",
              formatList(globalOptionList),
              ""
            ]);
          }
        }
        const commandList = helper.visibleCommands(cmd).map((cmd2) => {
          return formatItem(
            helper.subcommandTerm(cmd2),
            helper.subcommandDescription(cmd2)
          );
        });
        if (commandList.length > 0) {
          output = output.concat(["Commands:", formatList(commandList), ""]);
        }
        return output.join("\n");
      }
      /**
       * Calculate the pad width from the maximum term length.
       *
       * @param {Command} cmd
       * @param {Help} helper
       * @returns {number}
       */
      padWidth(cmd, helper) {
        return Math.max(
          helper.longestOptionTermLength(cmd, helper),
          helper.longestGlobalOptionTermLength(cmd, helper),
          helper.longestSubcommandTermLength(cmd, helper),
          helper.longestArgumentTermLength(cmd, helper)
        );
      }
      /**
       * Wrap the given string to width characters per line, with lines after the first indented.
       * Do not wrap if insufficient room for wrapping (minColumnWidth), or string is manually formatted.
       *
       * @param {string} str
       * @param {number} width
       * @param {number} indent
       * @param {number} [minColumnWidth=40]
       * @return {string}
       *
       */
      wrap(str, width, indent, minColumnWidth = 40) {
        const indents = " \\f\\t\\v\xA0\u1680\u2000-\u200A\u202F\u205F\u3000\uFEFF";
        const manualIndent = new RegExp(`[\\n][${indents}]+`);
        if (str.match(manualIndent)) return str;
        const columnWidth = width - indent;
        if (columnWidth < minColumnWidth) return str;
        const leadingStr = str.slice(0, indent);
        const columnText = str.slice(indent).replace("\r\n", "\n");
        const indentString = " ".repeat(indent);
        const zeroWidthSpace = "\u200B";
        const breaks = `\\s${zeroWidthSpace}`;
        const regex = new RegExp(
          `
|.{1,${columnWidth - 1}}([${breaks}]|$)|[^${breaks}]+?([${breaks}]|$)`,
          "g"
        );
        const lines = columnText.match(regex) || [];
        return leadingStr + lines.map((line, i) => {
          if (line === "\n") return "";
          return (i > 0 ? indentString : "") + line.trimEnd();
        }).join("\n");
      }
    };
    exports.Help = Help2;
  }
});

// node_modules/commander/lib/option.js
var require_option = __commonJS({
  "node_modules/commander/lib/option.js"(exports) {
    var { InvalidArgumentError: InvalidArgumentError2 } = require_error();
    var Option2 = class {
      /**
       * Initialize a new `Option` with the given `flags` and `description`.
       *
       * @param {string} flags
       * @param {string} [description]
       */
      constructor(flags, description) {
        this.flags = flags;
        this.description = description || "";
        this.required = flags.includes("<");
        this.optional = flags.includes("[");
        this.variadic = /\w\.\.\.[>\]]$/.test(flags);
        this.mandatory = false;
        const optionFlags = splitOptionFlags(flags);
        this.short = optionFlags.shortFlag;
        this.long = optionFlags.longFlag;
        this.negate = false;
        if (this.long) {
          this.negate = this.long.startsWith("--no-");
        }
        this.defaultValue = void 0;
        this.defaultValueDescription = void 0;
        this.presetArg = void 0;
        this.envVar = void 0;
        this.parseArg = void 0;
        this.hidden = false;
        this.argChoices = void 0;
        this.conflictsWith = [];
        this.implied = void 0;
      }
      /**
       * Set the default value, and optionally supply the description to be displayed in the help.
       *
       * @param {*} value
       * @param {string} [description]
       * @return {Option}
       */
      default(value, description) {
        this.defaultValue = value;
        this.defaultValueDescription = description;
        return this;
      }
      /**
       * Preset to use when option used without option-argument, especially optional but also boolean and negated.
       * The custom processing (parseArg) is called.
       *
       * @example
       * new Option('--color').default('GREYSCALE').preset('RGB');
       * new Option('--donate [amount]').preset('20').argParser(parseFloat);
       *
       * @param {*} arg
       * @return {Option}
       */
      preset(arg) {
        this.presetArg = arg;
        return this;
      }
      /**
       * Add option name(s) that conflict with this option.
       * An error will be displayed if conflicting options are found during parsing.
       *
       * @example
       * new Option('--rgb').conflicts('cmyk');
       * new Option('--js').conflicts(['ts', 'jsx']);
       *
       * @param {(string | string[])} names
       * @return {Option}
       */
      conflicts(names) {
        this.conflictsWith = this.conflictsWith.concat(names);
        return this;
      }
      /**
       * Specify implied option values for when this option is set and the implied options are not.
       *
       * The custom processing (parseArg) is not called on the implied values.
       *
       * @example
       * program
       *   .addOption(new Option('--log', 'write logging information to file'))
       *   .addOption(new Option('--trace', 'log extra details').implies({ log: 'trace.txt' }));
       *
       * @param {object} impliedOptionValues
       * @return {Option}
       */
      implies(impliedOptionValues) {
        let newImplied = impliedOptionValues;
        if (typeof impliedOptionValues === "string") {
          newImplied = { [impliedOptionValues]: true };
        }
        this.implied = Object.assign(this.implied || {}, newImplied);
        return this;
      }
      /**
       * Set environment variable to check for option value.
       *
       * An environment variable is only used if when processed the current option value is
       * undefined, or the source of the current value is 'default' or 'config' or 'env'.
       *
       * @param {string} name
       * @return {Option}
       */
      env(name) {
        this.envVar = name;
        return this;
      }
      /**
       * Set the custom handler for processing CLI option arguments into option values.
       *
       * @param {Function} [fn]
       * @return {Option}
       */
      argParser(fn) {
        this.parseArg = fn;
        return this;
      }
      /**
       * Whether the option is mandatory and must have a value after parsing.
       *
       * @param {boolean} [mandatory=true]
       * @return {Option}
       */
      makeOptionMandatory(mandatory = true) {
        this.mandatory = !!mandatory;
        return this;
      }
      /**
       * Hide option in help.
       *
       * @param {boolean} [hide=true]
       * @return {Option}
       */
      hideHelp(hide = true) {
        this.hidden = !!hide;
        return this;
      }
      /**
       * @package
       */
      _concatValue(value, previous) {
        if (previous === this.defaultValue || !Array.isArray(previous)) {
          return [value];
        }
        return previous.concat(value);
      }
      /**
       * Only allow option value to be one of choices.
       *
       * @param {string[]} values
       * @return {Option}
       */
      choices(values) {
        this.argChoices = values.slice();
        this.parseArg = (arg, previous) => {
          if (!this.argChoices.includes(arg)) {
            throw new InvalidArgumentError2(
              `Allowed choices are ${this.argChoices.join(", ")}.`
            );
          }
          if (this.variadic) {
            return this._concatValue(arg, previous);
          }
          return arg;
        };
        return this;
      }
      /**
       * Return option name.
       *
       * @return {string}
       */
      name() {
        if (this.long) {
          return this.long.replace(/^--/, "");
        }
        return this.short.replace(/^-/, "");
      }
      /**
       * Return option name, in a camelcase format that can be used
       * as a object attribute key.
       *
       * @return {string}
       */
      attributeName() {
        return camelcase(this.name().replace(/^no-/, ""));
      }
      /**
       * Check if `arg` matches the short or long flag.
       *
       * @param {string} arg
       * @return {boolean}
       * @package
       */
      is(arg) {
        return this.short === arg || this.long === arg;
      }
      /**
       * Return whether a boolean option.
       *
       * Options are one of boolean, negated, required argument, or optional argument.
       *
       * @return {boolean}
       * @package
       */
      isBoolean() {
        return !this.required && !this.optional && !this.negate;
      }
    };
    var DualOptions = class {
      /**
       * @param {Option[]} options
       */
      constructor(options) {
        this.positiveOptions = /* @__PURE__ */ new Map();
        this.negativeOptions = /* @__PURE__ */ new Map();
        this.dualOptions = /* @__PURE__ */ new Set();
        options.forEach((option) => {
          if (option.negate) {
            this.negativeOptions.set(option.attributeName(), option);
          } else {
            this.positiveOptions.set(option.attributeName(), option);
          }
        });
        this.negativeOptions.forEach((value, key) => {
          if (this.positiveOptions.has(key)) {
            this.dualOptions.add(key);
          }
        });
      }
      /**
       * Did the value come from the option, and not from possible matching dual option?
       *
       * @param {*} value
       * @param {Option} option
       * @returns {boolean}
       */
      valueFromOption(value, option) {
        const optionKey = option.attributeName();
        if (!this.dualOptions.has(optionKey)) return true;
        const preset = this.negativeOptions.get(optionKey).presetArg;
        const negativeValue = preset !== void 0 ? preset : false;
        return option.negate === (negativeValue === value);
      }
    };
    function camelcase(str) {
      return str.split("-").reduce((str2, word) => {
        return str2 + word[0].toUpperCase() + word.slice(1);
      });
    }
    function splitOptionFlags(flags) {
      let shortFlag;
      let longFlag;
      const flagParts = flags.split(/[ |,]+/);
      if (flagParts.length > 1 && !/^[[<]/.test(flagParts[1]))
        shortFlag = flagParts.shift();
      longFlag = flagParts.shift();
      if (!shortFlag && /^-[^-]$/.test(longFlag)) {
        shortFlag = longFlag;
        longFlag = void 0;
      }
      return { shortFlag, longFlag };
    }
    exports.Option = Option2;
    exports.DualOptions = DualOptions;
  }
});

// node_modules/commander/lib/suggestSimilar.js
var require_suggestSimilar = __commonJS({
  "node_modules/commander/lib/suggestSimilar.js"(exports) {
    var maxDistance = 3;
    function editDistance(a, b) {
      if (Math.abs(a.length - b.length) > maxDistance)
        return Math.max(a.length, b.length);
      const d = [];
      for (let i = 0; i <= a.length; i++) {
        d[i] = [i];
      }
      for (let j = 0; j <= b.length; j++) {
        d[0][j] = j;
      }
      for (let j = 1; j <= b.length; j++) {
        for (let i = 1; i <= a.length; i++) {
          let cost = 1;
          if (a[i - 1] === b[j - 1]) {
            cost = 0;
          } else {
            cost = 1;
          }
          d[i][j] = Math.min(
            d[i - 1][j] + 1,
            // deletion
            d[i][j - 1] + 1,
            // insertion
            d[i - 1][j - 1] + cost
            // substitution
          );
          if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
            d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
          }
        }
      }
      return d[a.length][b.length];
    }
    function suggestSimilar(word, candidates) {
      if (!candidates || candidates.length === 0) return "";
      candidates = Array.from(new Set(candidates));
      const searchingOptions = word.startsWith("--");
      if (searchingOptions) {
        word = word.slice(2);
        candidates = candidates.map((candidate) => candidate.slice(2));
      }
      let similar = [];
      let bestDistance = maxDistance;
      const minSimilarity = 0.4;
      candidates.forEach((candidate) => {
        if (candidate.length <= 1) return;
        const distance = editDistance(word, candidate);
        const length = Math.max(word.length, candidate.length);
        const similarity = (length - distance) / length;
        if (similarity > minSimilarity) {
          if (distance < bestDistance) {
            bestDistance = distance;
            similar = [candidate];
          } else if (distance === bestDistance) {
            similar.push(candidate);
          }
        }
      });
      similar.sort((a, b) => a.localeCompare(b));
      if (searchingOptions) {
        similar = similar.map((candidate) => `--${candidate}`);
      }
      if (similar.length > 1) {
        return `
(Did you mean one of ${similar.join(", ")}?)`;
      }
      if (similar.length === 1) {
        return `
(Did you mean ${similar[0]}?)`;
      }
      return "";
    }
    exports.suggestSimilar = suggestSimilar;
  }
});

// node_modules/commander/lib/command.js
var require_command = __commonJS({
  "node_modules/commander/lib/command.js"(exports) {
    var EventEmitter = __require("node:events").EventEmitter;
    var childProcess = __require("node:child_process");
    var path11 = __require("node:path");
    var fs10 = __require("node:fs");
    var process2 = __require("node:process");
    var { Argument: Argument2, humanReadableArgName } = require_argument();
    var { CommanderError: CommanderError2 } = require_error();
    var { Help: Help2 } = require_help();
    var { Option: Option2, DualOptions } = require_option();
    var { suggestSimilar } = require_suggestSimilar();
    var Command2 = class _Command extends EventEmitter {
      /**
       * Initialize a new `Command`.
       *
       * @param {string} [name]
       */
      constructor(name) {
        super();
        this.commands = [];
        this.options = [];
        this.parent = null;
        this._allowUnknownOption = false;
        this._allowExcessArguments = true;
        this.registeredArguments = [];
        this._args = this.registeredArguments;
        this.args = [];
        this.rawArgs = [];
        this.processedArgs = [];
        this._scriptPath = null;
        this._name = name || "";
        this._optionValues = {};
        this._optionValueSources = {};
        this._storeOptionsAsProperties = false;
        this._actionHandler = null;
        this._executableHandler = false;
        this._executableFile = null;
        this._executableDir = null;
        this._defaultCommandName = null;
        this._exitCallback = null;
        this._aliases = [];
        this._combineFlagAndOptionalValue = true;
        this._description = "";
        this._summary = "";
        this._argsDescription = void 0;
        this._enablePositionalOptions = false;
        this._passThroughOptions = false;
        this._lifeCycleHooks = {};
        this._showHelpAfterError = false;
        this._showSuggestionAfterError = true;
        this._outputConfiguration = {
          writeOut: (str) => process2.stdout.write(str),
          writeErr: (str) => process2.stderr.write(str),
          getOutHelpWidth: () => process2.stdout.isTTY ? process2.stdout.columns : void 0,
          getErrHelpWidth: () => process2.stderr.isTTY ? process2.stderr.columns : void 0,
          outputError: (str, write) => write(str)
        };
        this._hidden = false;
        this._helpOption = void 0;
        this._addImplicitHelpCommand = void 0;
        this._helpCommand = void 0;
        this._helpConfiguration = {};
      }
      /**
       * Copy settings that are useful to have in common across root command and subcommands.
       *
       * (Used internally when adding a command using `.command()` so subcommands inherit parent settings.)
       *
       * @param {Command} sourceCommand
       * @return {Command} `this` command for chaining
       */
      copyInheritedSettings(sourceCommand) {
        this._outputConfiguration = sourceCommand._outputConfiguration;
        this._helpOption = sourceCommand._helpOption;
        this._helpCommand = sourceCommand._helpCommand;
        this._helpConfiguration = sourceCommand._helpConfiguration;
        this._exitCallback = sourceCommand._exitCallback;
        this._storeOptionsAsProperties = sourceCommand._storeOptionsAsProperties;
        this._combineFlagAndOptionalValue = sourceCommand._combineFlagAndOptionalValue;
        this._allowExcessArguments = sourceCommand._allowExcessArguments;
        this._enablePositionalOptions = sourceCommand._enablePositionalOptions;
        this._showHelpAfterError = sourceCommand._showHelpAfterError;
        this._showSuggestionAfterError = sourceCommand._showSuggestionAfterError;
        return this;
      }
      /**
       * @returns {Command[]}
       * @private
       */
      _getCommandAndAncestors() {
        const result = [];
        for (let command = this; command; command = command.parent) {
          result.push(command);
        }
        return result;
      }
      /**
       * Define a command.
       *
       * There are two styles of command: pay attention to where to put the description.
       *
       * @example
       * // Command implemented using action handler (description is supplied separately to `.command`)
       * program
       *   .command('clone <source> [destination]')
       *   .description('clone a repository into a newly created directory')
       *   .action((source, destination) => {
       *     console.log('clone command called');
       *   });
       *
       * // Command implemented using separate executable file (description is second parameter to `.command`)
       * program
       *   .command('start <service>', 'start named service')
       *   .command('stop [service]', 'stop named service, or all if no name supplied');
       *
       * @param {string} nameAndArgs - command name and arguments, args are `<required>` or `[optional]` and last may also be `variadic...`
       * @param {(object | string)} [actionOptsOrExecDesc] - configuration options (for action), or description (for executable)
       * @param {object} [execOpts] - configuration options (for executable)
       * @return {Command} returns new command for action handler, or `this` for executable command
       */
      command(nameAndArgs, actionOptsOrExecDesc, execOpts) {
        let desc = actionOptsOrExecDesc;
        let opts = execOpts;
        if (typeof desc === "object" && desc !== null) {
          opts = desc;
          desc = null;
        }
        opts = opts || {};
        const [, name, args] = nameAndArgs.match(/([^ ]+) *(.*)/);
        const cmd = this.createCommand(name);
        if (desc) {
          cmd.description(desc);
          cmd._executableHandler = true;
        }
        if (opts.isDefault) this._defaultCommandName = cmd._name;
        cmd._hidden = !!(opts.noHelp || opts.hidden);
        cmd._executableFile = opts.executableFile || null;
        if (args) cmd.arguments(args);
        this._registerCommand(cmd);
        cmd.parent = this;
        cmd.copyInheritedSettings(this);
        if (desc) return this;
        return cmd;
      }
      /**
       * Factory routine to create a new unattached command.
       *
       * See .command() for creating an attached subcommand, which uses this routine to
       * create the command. You can override createCommand to customise subcommands.
       *
       * @param {string} [name]
       * @return {Command} new command
       */
      createCommand(name) {
        return new _Command(name);
      }
      /**
       * You can customise the help with a subclass of Help by overriding createHelp,
       * or by overriding Help properties using configureHelp().
       *
       * @return {Help}
       */
      createHelp() {
        return Object.assign(new Help2(), this.configureHelp());
      }
      /**
       * You can customise the help by overriding Help properties using configureHelp(),
       * or with a subclass of Help by overriding createHelp().
       *
       * @param {object} [configuration] - configuration options
       * @return {(Command | object)} `this` command for chaining, or stored configuration
       */
      configureHelp(configuration) {
        if (configuration === void 0) return this._helpConfiguration;
        this._helpConfiguration = configuration;
        return this;
      }
      /**
       * The default output goes to stdout and stderr. You can customise this for special
       * applications. You can also customise the display of errors by overriding outputError.
       *
       * The configuration properties are all functions:
       *
       *     // functions to change where being written, stdout and stderr
       *     writeOut(str)
       *     writeErr(str)
       *     // matching functions to specify width for wrapping help
       *     getOutHelpWidth()
       *     getErrHelpWidth()
       *     // functions based on what is being written out
       *     outputError(str, write) // used for displaying errors, and not used for displaying help
       *
       * @param {object} [configuration] - configuration options
       * @return {(Command | object)} `this` command for chaining, or stored configuration
       */
      configureOutput(configuration) {
        if (configuration === void 0) return this._outputConfiguration;
        Object.assign(this._outputConfiguration, configuration);
        return this;
      }
      /**
       * Display the help or a custom message after an error occurs.
       *
       * @param {(boolean|string)} [displayHelp]
       * @return {Command} `this` command for chaining
       */
      showHelpAfterError(displayHelp = true) {
        if (typeof displayHelp !== "string") displayHelp = !!displayHelp;
        this._showHelpAfterError = displayHelp;
        return this;
      }
      /**
       * Display suggestion of similar commands for unknown commands, or options for unknown options.
       *
       * @param {boolean} [displaySuggestion]
       * @return {Command} `this` command for chaining
       */
      showSuggestionAfterError(displaySuggestion = true) {
        this._showSuggestionAfterError = !!displaySuggestion;
        return this;
      }
      /**
       * Add a prepared subcommand.
       *
       * See .command() for creating an attached subcommand which inherits settings from its parent.
       *
       * @param {Command} cmd - new subcommand
       * @param {object} [opts] - configuration options
       * @return {Command} `this` command for chaining
       */
      addCommand(cmd, opts) {
        if (!cmd._name) {
          throw new Error(`Command passed to .addCommand() must have a name
- specify the name in Command constructor or using .name()`);
        }
        opts = opts || {};
        if (opts.isDefault) this._defaultCommandName = cmd._name;
        if (opts.noHelp || opts.hidden) cmd._hidden = true;
        this._registerCommand(cmd);
        cmd.parent = this;
        cmd._checkForBrokenPassThrough();
        return this;
      }
      /**
       * Factory routine to create a new unattached argument.
       *
       * See .argument() for creating an attached argument, which uses this routine to
       * create the argument. You can override createArgument to return a custom argument.
       *
       * @param {string} name
       * @param {string} [description]
       * @return {Argument} new argument
       */
      createArgument(name, description) {
        return new Argument2(name, description);
      }
      /**
       * Define argument syntax for command.
       *
       * The default is that the argument is required, and you can explicitly
       * indicate this with <> around the name. Put [] around the name for an optional argument.
       *
       * @example
       * program.argument('<input-file>');
       * program.argument('[output-file]');
       *
       * @param {string} name
       * @param {string} [description]
       * @param {(Function|*)} [fn] - custom argument processing function
       * @param {*} [defaultValue]
       * @return {Command} `this` command for chaining
       */
      argument(name, description, fn, defaultValue) {
        const argument = this.createArgument(name, description);
        if (typeof fn === "function") {
          argument.default(defaultValue).argParser(fn);
        } else {
          argument.default(fn);
        }
        this.addArgument(argument);
        return this;
      }
      /**
       * Define argument syntax for command, adding multiple at once (without descriptions).
       *
       * See also .argument().
       *
       * @example
       * program.arguments('<cmd> [env]');
       *
       * @param {string} names
       * @return {Command} `this` command for chaining
       */
      arguments(names) {
        names.trim().split(/ +/).forEach((detail) => {
          this.argument(detail);
        });
        return this;
      }
      /**
       * Define argument syntax for command, adding a prepared argument.
       *
       * @param {Argument} argument
       * @return {Command} `this` command for chaining
       */
      addArgument(argument) {
        const previousArgument = this.registeredArguments.slice(-1)[0];
        if (previousArgument && previousArgument.variadic) {
          throw new Error(
            `only the last argument can be variadic '${previousArgument.name()}'`
          );
        }
        if (argument.required && argument.defaultValue !== void 0 && argument.parseArg === void 0) {
          throw new Error(
            `a default value for a required argument is never used: '${argument.name()}'`
          );
        }
        this.registeredArguments.push(argument);
        return this;
      }
      /**
       * Customise or override default help command. By default a help command is automatically added if your command has subcommands.
       *
       * @example
       *    program.helpCommand('help [cmd]');
       *    program.helpCommand('help [cmd]', 'show help');
       *    program.helpCommand(false); // suppress default help command
       *    program.helpCommand(true); // add help command even if no subcommands
       *
       * @param {string|boolean} enableOrNameAndArgs - enable with custom name and/or arguments, or boolean to override whether added
       * @param {string} [description] - custom description
       * @return {Command} `this` command for chaining
       */
      helpCommand(enableOrNameAndArgs, description) {
        if (typeof enableOrNameAndArgs === "boolean") {
          this._addImplicitHelpCommand = enableOrNameAndArgs;
          return this;
        }
        enableOrNameAndArgs = enableOrNameAndArgs ?? "help [command]";
        const [, helpName, helpArgs] = enableOrNameAndArgs.match(/([^ ]+) *(.*)/);
        const helpDescription = description ?? "display help for command";
        const helpCommand = this.createCommand(helpName);
        helpCommand.helpOption(false);
        if (helpArgs) helpCommand.arguments(helpArgs);
        if (helpDescription) helpCommand.description(helpDescription);
        this._addImplicitHelpCommand = true;
        this._helpCommand = helpCommand;
        return this;
      }
      /**
       * Add prepared custom help command.
       *
       * @param {(Command|string|boolean)} helpCommand - custom help command, or deprecated enableOrNameAndArgs as for `.helpCommand()`
       * @param {string} [deprecatedDescription] - deprecated custom description used with custom name only
       * @return {Command} `this` command for chaining
       */
      addHelpCommand(helpCommand, deprecatedDescription) {
        if (typeof helpCommand !== "object") {
          this.helpCommand(helpCommand, deprecatedDescription);
          return this;
        }
        this._addImplicitHelpCommand = true;
        this._helpCommand = helpCommand;
        return this;
      }
      /**
       * Lazy create help command.
       *
       * @return {(Command|null)}
       * @package
       */
      _getHelpCommand() {
        const hasImplicitHelpCommand = this._addImplicitHelpCommand ?? (this.commands.length && !this._actionHandler && !this._findCommand("help"));
        if (hasImplicitHelpCommand) {
          if (this._helpCommand === void 0) {
            this.helpCommand(void 0, void 0);
          }
          return this._helpCommand;
        }
        return null;
      }
      /**
       * Add hook for life cycle event.
       *
       * @param {string} event
       * @param {Function} listener
       * @return {Command} `this` command for chaining
       */
      hook(event, listener) {
        const allowedValues = ["preSubcommand", "preAction", "postAction"];
        if (!allowedValues.includes(event)) {
          throw new Error(`Unexpected value for event passed to hook : '${event}'.
Expecting one of '${allowedValues.join("', '")}'`);
        }
        if (this._lifeCycleHooks[event]) {
          this._lifeCycleHooks[event].push(listener);
        } else {
          this._lifeCycleHooks[event] = [listener];
        }
        return this;
      }
      /**
       * Register callback to use as replacement for calling process.exit.
       *
       * @param {Function} [fn] optional callback which will be passed a CommanderError, defaults to throwing
       * @return {Command} `this` command for chaining
       */
      exitOverride(fn) {
        if (fn) {
          this._exitCallback = fn;
        } else {
          this._exitCallback = (err) => {
            if (err.code !== "commander.executeSubCommandAsync") {
              throw err;
            } else {
            }
          };
        }
        return this;
      }
      /**
       * Call process.exit, and _exitCallback if defined.
       *
       * @param {number} exitCode exit code for using with process.exit
       * @param {string} code an id string representing the error
       * @param {string} message human-readable description of the error
       * @return never
       * @private
       */
      _exit(exitCode, code, message) {
        if (this._exitCallback) {
          this._exitCallback(new CommanderError2(exitCode, code, message));
        }
        process2.exit(exitCode);
      }
      /**
       * Register callback `fn` for the command.
       *
       * @example
       * program
       *   .command('serve')
       *   .description('start service')
       *   .action(function() {
       *      // do work here
       *   });
       *
       * @param {Function} fn
       * @return {Command} `this` command for chaining
       */
      action(fn) {
        const listener = (args) => {
          const expectedArgsCount = this.registeredArguments.length;
          const actionArgs = args.slice(0, expectedArgsCount);
          if (this._storeOptionsAsProperties) {
            actionArgs[expectedArgsCount] = this;
          } else {
            actionArgs[expectedArgsCount] = this.opts();
          }
          actionArgs.push(this);
          return fn.apply(this, actionArgs);
        };
        this._actionHandler = listener;
        return this;
      }
      /**
       * Factory routine to create a new unattached option.
       *
       * See .option() for creating an attached option, which uses this routine to
       * create the option. You can override createOption to return a custom option.
       *
       * @param {string} flags
       * @param {string} [description]
       * @return {Option} new option
       */
      createOption(flags, description) {
        return new Option2(flags, description);
      }
      /**
       * Wrap parseArgs to catch 'commander.invalidArgument'.
       *
       * @param {(Option | Argument)} target
       * @param {string} value
       * @param {*} previous
       * @param {string} invalidArgumentMessage
       * @private
       */
      _callParseArg(target, value, previous, invalidArgumentMessage) {
        try {
          return target.parseArg(value, previous);
        } catch (err) {
          if (err.code === "commander.invalidArgument") {
            const message = `${invalidArgumentMessage} ${err.message}`;
            this.error(message, { exitCode: err.exitCode, code: err.code });
          }
          throw err;
        }
      }
      /**
       * Check for option flag conflicts.
       * Register option if no conflicts found, or throw on conflict.
       *
       * @param {Option} option
       * @private
       */
      _registerOption(option) {
        const matchingOption = option.short && this._findOption(option.short) || option.long && this._findOption(option.long);
        if (matchingOption) {
          const matchingFlag = option.long && this._findOption(option.long) ? option.long : option.short;
          throw new Error(`Cannot add option '${option.flags}'${this._name && ` to command '${this._name}'`} due to conflicting flag '${matchingFlag}'
-  already used by option '${matchingOption.flags}'`);
        }
        this.options.push(option);
      }
      /**
       * Check for command name and alias conflicts with existing commands.
       * Register command if no conflicts found, or throw on conflict.
       *
       * @param {Command} command
       * @private
       */
      _registerCommand(command) {
        const knownBy = (cmd) => {
          return [cmd.name()].concat(cmd.aliases());
        };
        const alreadyUsed = knownBy(command).find(
          (name) => this._findCommand(name)
        );
        if (alreadyUsed) {
          const existingCmd = knownBy(this._findCommand(alreadyUsed)).join("|");
          const newCmd = knownBy(command).join("|");
          throw new Error(
            `cannot add command '${newCmd}' as already have command '${existingCmd}'`
          );
        }
        this.commands.push(command);
      }
      /**
       * Add an option.
       *
       * @param {Option} option
       * @return {Command} `this` command for chaining
       */
      addOption(option) {
        this._registerOption(option);
        const oname = option.name();
        const name = option.attributeName();
        if (option.negate) {
          const positiveLongFlag = option.long.replace(/^--no-/, "--");
          if (!this._findOption(positiveLongFlag)) {
            this.setOptionValueWithSource(
              name,
              option.defaultValue === void 0 ? true : option.defaultValue,
              "default"
            );
          }
        } else if (option.defaultValue !== void 0) {
          this.setOptionValueWithSource(name, option.defaultValue, "default");
        }
        const handleOptionValue = (val, invalidValueMessage, valueSource) => {
          if (val == null && option.presetArg !== void 0) {
            val = option.presetArg;
          }
          const oldValue = this.getOptionValue(name);
          if (val !== null && option.parseArg) {
            val = this._callParseArg(option, val, oldValue, invalidValueMessage);
          } else if (val !== null && option.variadic) {
            val = option._concatValue(val, oldValue);
          }
          if (val == null) {
            if (option.negate) {
              val = false;
            } else if (option.isBoolean() || option.optional) {
              val = true;
            } else {
              val = "";
            }
          }
          this.setOptionValueWithSource(name, val, valueSource);
        };
        this.on("option:" + oname, (val) => {
          const invalidValueMessage = `error: option '${option.flags}' argument '${val}' is invalid.`;
          handleOptionValue(val, invalidValueMessage, "cli");
        });
        if (option.envVar) {
          this.on("optionEnv:" + oname, (val) => {
            const invalidValueMessage = `error: option '${option.flags}' value '${val}' from env '${option.envVar}' is invalid.`;
            handleOptionValue(val, invalidValueMessage, "env");
          });
        }
        return this;
      }
      /**
       * Internal implementation shared by .option() and .requiredOption()
       *
       * @return {Command} `this` command for chaining
       * @private
       */
      _optionEx(config, flags, description, fn, defaultValue) {
        if (typeof flags === "object" && flags instanceof Option2) {
          throw new Error(
            "To add an Option object use addOption() instead of option() or requiredOption()"
          );
        }
        const option = this.createOption(flags, description);
        option.makeOptionMandatory(!!config.mandatory);
        if (typeof fn === "function") {
          option.default(defaultValue).argParser(fn);
        } else if (fn instanceof RegExp) {
          const regex = fn;
          fn = (val, def) => {
            const m = regex.exec(val);
            return m ? m[0] : def;
          };
          option.default(defaultValue).argParser(fn);
        } else {
          option.default(fn);
        }
        return this.addOption(option);
      }
      /**
       * Define option with `flags`, `description`, and optional argument parsing function or `defaultValue` or both.
       *
       * The `flags` string contains the short and/or long flags, separated by comma, a pipe or space. A required
       * option-argument is indicated by `<>` and an optional option-argument by `[]`.
       *
       * See the README for more details, and see also addOption() and requiredOption().
       *
       * @example
       * program
       *     .option('-p, --pepper', 'add pepper')
       *     .option('-p, --pizza-type <TYPE>', 'type of pizza') // required option-argument
       *     .option('-c, --cheese [CHEESE]', 'add extra cheese', 'mozzarella') // optional option-argument with default
       *     .option('-t, --tip <VALUE>', 'add tip to purchase cost', parseFloat) // custom parse function
       *
       * @param {string} flags
       * @param {string} [description]
       * @param {(Function|*)} [parseArg] - custom option processing function or default value
       * @param {*} [defaultValue]
       * @return {Command} `this` command for chaining
       */
      option(flags, description, parseArg, defaultValue) {
        return this._optionEx({}, flags, description, parseArg, defaultValue);
      }
      /**
       * Add a required option which must have a value after parsing. This usually means
       * the option must be specified on the command line. (Otherwise the same as .option().)
       *
       * The `flags` string contains the short and/or long flags, separated by comma, a pipe or space.
       *
       * @param {string} flags
       * @param {string} [description]
       * @param {(Function|*)} [parseArg] - custom option processing function or default value
       * @param {*} [defaultValue]
       * @return {Command} `this` command for chaining
       */
      requiredOption(flags, description, parseArg, defaultValue) {
        return this._optionEx(
          { mandatory: true },
          flags,
          description,
          parseArg,
          defaultValue
        );
      }
      /**
       * Alter parsing of short flags with optional values.
       *
       * @example
       * // for `.option('-f,--flag [value]'):
       * program.combineFlagAndOptionalValue(true);  // `-f80` is treated like `--flag=80`, this is the default behaviour
       * program.combineFlagAndOptionalValue(false) // `-fb` is treated like `-f -b`
       *
       * @param {boolean} [combine] - if `true` or omitted, an optional value can be specified directly after the flag.
       * @return {Command} `this` command for chaining
       */
      combineFlagAndOptionalValue(combine = true) {
        this._combineFlagAndOptionalValue = !!combine;
        return this;
      }
      /**
       * Allow unknown options on the command line.
       *
       * @param {boolean} [allowUnknown] - if `true` or omitted, no error will be thrown for unknown options.
       * @return {Command} `this` command for chaining
       */
      allowUnknownOption(allowUnknown = true) {
        this._allowUnknownOption = !!allowUnknown;
        return this;
      }
      /**
       * Allow excess command-arguments on the command line. Pass false to make excess arguments an error.
       *
       * @param {boolean} [allowExcess] - if `true` or omitted, no error will be thrown for excess arguments.
       * @return {Command} `this` command for chaining
       */
      allowExcessArguments(allowExcess = true) {
        this._allowExcessArguments = !!allowExcess;
        return this;
      }
      /**
       * Enable positional options. Positional means global options are specified before subcommands which lets
       * subcommands reuse the same option names, and also enables subcommands to turn on passThroughOptions.
       * The default behaviour is non-positional and global options may appear anywhere on the command line.
       *
       * @param {boolean} [positional]
       * @return {Command} `this` command for chaining
       */
      enablePositionalOptions(positional = true) {
        this._enablePositionalOptions = !!positional;
        return this;
      }
      /**
       * Pass through options that come after command-arguments rather than treat them as command-options,
       * so actual command-options come before command-arguments. Turning this on for a subcommand requires
       * positional options to have been enabled on the program (parent commands).
       * The default behaviour is non-positional and options may appear before or after command-arguments.
       *
       * @param {boolean} [passThrough] for unknown options.
       * @return {Command} `this` command for chaining
       */
      passThroughOptions(passThrough = true) {
        this._passThroughOptions = !!passThrough;
        this._checkForBrokenPassThrough();
        return this;
      }
      /**
       * @private
       */
      _checkForBrokenPassThrough() {
        if (this.parent && this._passThroughOptions && !this.parent._enablePositionalOptions) {
          throw new Error(
            `passThroughOptions cannot be used for '${this._name}' without turning on enablePositionalOptions for parent command(s)`
          );
        }
      }
      /**
       * Whether to store option values as properties on command object,
       * or store separately (specify false). In both cases the option values can be accessed using .opts().
       *
       * @param {boolean} [storeAsProperties=true]
       * @return {Command} `this` command for chaining
       */
      storeOptionsAsProperties(storeAsProperties = true) {
        if (this.options.length) {
          throw new Error("call .storeOptionsAsProperties() before adding options");
        }
        if (Object.keys(this._optionValues).length) {
          throw new Error(
            "call .storeOptionsAsProperties() before setting option values"
          );
        }
        this._storeOptionsAsProperties = !!storeAsProperties;
        return this;
      }
      /**
       * Retrieve option value.
       *
       * @param {string} key
       * @return {object} value
       */
      getOptionValue(key) {
        if (this._storeOptionsAsProperties) {
          return this[key];
        }
        return this._optionValues[key];
      }
      /**
       * Store option value.
       *
       * @param {string} key
       * @param {object} value
       * @return {Command} `this` command for chaining
       */
      setOptionValue(key, value) {
        return this.setOptionValueWithSource(key, value, void 0);
      }
      /**
       * Store option value and where the value came from.
       *
       * @param {string} key
       * @param {object} value
       * @param {string} source - expected values are default/config/env/cli/implied
       * @return {Command} `this` command for chaining
       */
      setOptionValueWithSource(key, value, source) {
        if (this._storeOptionsAsProperties) {
          this[key] = value;
        } else {
          this._optionValues[key] = value;
        }
        this._optionValueSources[key] = source;
        return this;
      }
      /**
       * Get source of option value.
       * Expected values are default | config | env | cli | implied
       *
       * @param {string} key
       * @return {string}
       */
      getOptionValueSource(key) {
        return this._optionValueSources[key];
      }
      /**
       * Get source of option value. See also .optsWithGlobals().
       * Expected values are default | config | env | cli | implied
       *
       * @param {string} key
       * @return {string}
       */
      getOptionValueSourceWithGlobals(key) {
        let source;
        this._getCommandAndAncestors().forEach((cmd) => {
          if (cmd.getOptionValueSource(key) !== void 0) {
            source = cmd.getOptionValueSource(key);
          }
        });
        return source;
      }
      /**
       * Get user arguments from implied or explicit arguments.
       * Side-effects: set _scriptPath if args included script. Used for default program name, and subcommand searches.
       *
       * @private
       */
      _prepareUserArgs(argv, parseOptions) {
        if (argv !== void 0 && !Array.isArray(argv)) {
          throw new Error("first parameter to parse must be array or undefined");
        }
        parseOptions = parseOptions || {};
        if (argv === void 0 && parseOptions.from === void 0) {
          if (process2.versions?.electron) {
            parseOptions.from = "electron";
          }
          const execArgv = process2.execArgv ?? [];
          if (execArgv.includes("-e") || execArgv.includes("--eval") || execArgv.includes("-p") || execArgv.includes("--print")) {
            parseOptions.from = "eval";
          }
        }
        if (argv === void 0) {
          argv = process2.argv;
        }
        this.rawArgs = argv.slice();
        let userArgs;
        switch (parseOptions.from) {
          case void 0:
          case "node":
            this._scriptPath = argv[1];
            userArgs = argv.slice(2);
            break;
          case "electron":
            if (process2.defaultApp) {
              this._scriptPath = argv[1];
              userArgs = argv.slice(2);
            } else {
              userArgs = argv.slice(1);
            }
            break;
          case "user":
            userArgs = argv.slice(0);
            break;
          case "eval":
            userArgs = argv.slice(1);
            break;
          default:
            throw new Error(
              `unexpected parse option { from: '${parseOptions.from}' }`
            );
        }
        if (!this._name && this._scriptPath)
          this.nameFromFilename(this._scriptPath);
        this._name = this._name || "program";
        return userArgs;
      }
      /**
       * Parse `argv`, setting options and invoking commands when defined.
       *
       * Use parseAsync instead of parse if any of your action handlers are async.
       *
       * Call with no parameters to parse `process.argv`. Detects Electron and special node options like `node --eval`. Easy mode!
       *
       * Or call with an array of strings to parse, and optionally where the user arguments start by specifying where the arguments are `from`:
       * - `'node'`: default, `argv[0]` is the application and `argv[1]` is the script being run, with user arguments after that
       * - `'electron'`: `argv[0]` is the application and `argv[1]` varies depending on whether the electron application is packaged
       * - `'user'`: just user arguments
       *
       * @example
       * program.parse(); // parse process.argv and auto-detect electron and special node flags
       * program.parse(process.argv); // assume argv[0] is app and argv[1] is script
       * program.parse(my-args, { from: 'user' }); // just user supplied arguments, nothing special about argv[0]
       *
       * @param {string[]} [argv] - optional, defaults to process.argv
       * @param {object} [parseOptions] - optionally specify style of options with from: node/user/electron
       * @param {string} [parseOptions.from] - where the args are from: 'node', 'user', 'electron'
       * @return {Command} `this` command for chaining
       */
      parse(argv, parseOptions) {
        const userArgs = this._prepareUserArgs(argv, parseOptions);
        this._parseCommand([], userArgs);
        return this;
      }
      /**
       * Parse `argv`, setting options and invoking commands when defined.
       *
       * Call with no parameters to parse `process.argv`. Detects Electron and special node options like `node --eval`. Easy mode!
       *
       * Or call with an array of strings to parse, and optionally where the user arguments start by specifying where the arguments are `from`:
       * - `'node'`: default, `argv[0]` is the application and `argv[1]` is the script being run, with user arguments after that
       * - `'electron'`: `argv[0]` is the application and `argv[1]` varies depending on whether the electron application is packaged
       * - `'user'`: just user arguments
       *
       * @example
       * await program.parseAsync(); // parse process.argv and auto-detect electron and special node flags
       * await program.parseAsync(process.argv); // assume argv[0] is app and argv[1] is script
       * await program.parseAsync(my-args, { from: 'user' }); // just user supplied arguments, nothing special about argv[0]
       *
       * @param {string[]} [argv]
       * @param {object} [parseOptions]
       * @param {string} parseOptions.from - where the args are from: 'node', 'user', 'electron'
       * @return {Promise}
       */
      async parseAsync(argv, parseOptions) {
        const userArgs = this._prepareUserArgs(argv, parseOptions);
        await this._parseCommand([], userArgs);
        return this;
      }
      /**
       * Execute a sub-command executable.
       *
       * @private
       */
      _executeSubCommand(subcommand, args) {
        args = args.slice();
        let launchWithNode = false;
        const sourceExt = [".js", ".ts", ".tsx", ".mjs", ".cjs"];
        function findFile(baseDir, baseName) {
          const localBin = path11.resolve(baseDir, baseName);
          if (fs10.existsSync(localBin)) return localBin;
          if (sourceExt.includes(path11.extname(baseName))) return void 0;
          const foundExt = sourceExt.find(
            (ext) => fs10.existsSync(`${localBin}${ext}`)
          );
          if (foundExt) return `${localBin}${foundExt}`;
          return void 0;
        }
        this._checkForMissingMandatoryOptions();
        this._checkForConflictingOptions();
        let executableFile = subcommand._executableFile || `${this._name}-${subcommand._name}`;
        let executableDir = this._executableDir || "";
        if (this._scriptPath) {
          let resolvedScriptPath;
          try {
            resolvedScriptPath = fs10.realpathSync(this._scriptPath);
          } catch (err) {
            resolvedScriptPath = this._scriptPath;
          }
          executableDir = path11.resolve(
            path11.dirname(resolvedScriptPath),
            executableDir
          );
        }
        if (executableDir) {
          let localFile = findFile(executableDir, executableFile);
          if (!localFile && !subcommand._executableFile && this._scriptPath) {
            const legacyName = path11.basename(
              this._scriptPath,
              path11.extname(this._scriptPath)
            );
            if (legacyName !== this._name) {
              localFile = findFile(
                executableDir,
                `${legacyName}-${subcommand._name}`
              );
            }
          }
          executableFile = localFile || executableFile;
        }
        launchWithNode = sourceExt.includes(path11.extname(executableFile));
        let proc;
        if (process2.platform !== "win32") {
          if (launchWithNode) {
            args.unshift(executableFile);
            args = incrementNodeInspectorPort(process2.execArgv).concat(args);
            proc = childProcess.spawn(process2.argv[0], args, { stdio: "inherit" });
          } else {
            proc = childProcess.spawn(executableFile, args, { stdio: "inherit" });
          }
        } else {
          args.unshift(executableFile);
          args = incrementNodeInspectorPort(process2.execArgv).concat(args);
          proc = childProcess.spawn(process2.execPath, args, { stdio: "inherit" });
        }
        if (!proc.killed) {
          const signals = ["SIGUSR1", "SIGUSR2", "SIGTERM", "SIGINT", "SIGHUP"];
          signals.forEach((signal) => {
            process2.on(signal, () => {
              if (proc.killed === false && proc.exitCode === null) {
                proc.kill(signal);
              }
            });
          });
        }
        const exitCallback = this._exitCallback;
        proc.on("close", (code) => {
          code = code ?? 1;
          if (!exitCallback) {
            process2.exit(code);
          } else {
            exitCallback(
              new CommanderError2(
                code,
                "commander.executeSubCommandAsync",
                "(close)"
              )
            );
          }
        });
        proc.on("error", (err) => {
          if (err.code === "ENOENT") {
            const executableDirMessage = executableDir ? `searched for local subcommand relative to directory '${executableDir}'` : "no directory for search for local subcommand, use .executableDir() to supply a custom directory";
            const executableMissing = `'${executableFile}' does not exist
 - if '${subcommand._name}' is not meant to be an executable command, remove description parameter from '.command()' and use '.description()' instead
 - if the default executable name is not suitable, use the executableFile option to supply a custom name or path
 - ${executableDirMessage}`;
            throw new Error(executableMissing);
          } else if (err.code === "EACCES") {
            throw new Error(`'${executableFile}' not executable`);
          }
          if (!exitCallback) {
            process2.exit(1);
          } else {
            const wrappedError = new CommanderError2(
              1,
              "commander.executeSubCommandAsync",
              "(error)"
            );
            wrappedError.nestedError = err;
            exitCallback(wrappedError);
          }
        });
        this.runningCommand = proc;
      }
      /**
       * @private
       */
      _dispatchSubcommand(commandName, operands, unknown) {
        const subCommand = this._findCommand(commandName);
        if (!subCommand) this.help({ error: true });
        let promiseChain;
        promiseChain = this._chainOrCallSubCommandHook(
          promiseChain,
          subCommand,
          "preSubcommand"
        );
        promiseChain = this._chainOrCall(promiseChain, () => {
          if (subCommand._executableHandler) {
            this._executeSubCommand(subCommand, operands.concat(unknown));
          } else {
            return subCommand._parseCommand(operands, unknown);
          }
        });
        return promiseChain;
      }
      /**
       * Invoke help directly if possible, or dispatch if necessary.
       * e.g. help foo
       *
       * @private
       */
      _dispatchHelpCommand(subcommandName) {
        if (!subcommandName) {
          this.help();
        }
        const subCommand = this._findCommand(subcommandName);
        if (subCommand && !subCommand._executableHandler) {
          subCommand.help();
        }
        return this._dispatchSubcommand(
          subcommandName,
          [],
          [this._getHelpOption()?.long ?? this._getHelpOption()?.short ?? "--help"]
        );
      }
      /**
       * Check this.args against expected this.registeredArguments.
       *
       * @private
       */
      _checkNumberOfArguments() {
        this.registeredArguments.forEach((arg, i) => {
          if (arg.required && this.args[i] == null) {
            this.missingArgument(arg.name());
          }
        });
        if (this.registeredArguments.length > 0 && this.registeredArguments[this.registeredArguments.length - 1].variadic) {
          return;
        }
        if (this.args.length > this.registeredArguments.length) {
          this._excessArguments(this.args);
        }
      }
      /**
       * Process this.args using this.registeredArguments and save as this.processedArgs!
       *
       * @private
       */
      _processArguments() {
        const myParseArg = (argument, value, previous) => {
          let parsedValue = value;
          if (value !== null && argument.parseArg) {
            const invalidValueMessage = `error: command-argument value '${value}' is invalid for argument '${argument.name()}'.`;
            parsedValue = this._callParseArg(
              argument,
              value,
              previous,
              invalidValueMessage
            );
          }
          return parsedValue;
        };
        this._checkNumberOfArguments();
        const processedArgs = [];
        this.registeredArguments.forEach((declaredArg, index) => {
          let value = declaredArg.defaultValue;
          if (declaredArg.variadic) {
            if (index < this.args.length) {
              value = this.args.slice(index);
              if (declaredArg.parseArg) {
                value = value.reduce((processed, v) => {
                  return myParseArg(declaredArg, v, processed);
                }, declaredArg.defaultValue);
              }
            } else if (value === void 0) {
              value = [];
            }
          } else if (index < this.args.length) {
            value = this.args[index];
            if (declaredArg.parseArg) {
              value = myParseArg(declaredArg, value, declaredArg.defaultValue);
            }
          }
          processedArgs[index] = value;
        });
        this.processedArgs = processedArgs;
      }
      /**
       * Once we have a promise we chain, but call synchronously until then.
       *
       * @param {(Promise|undefined)} promise
       * @param {Function} fn
       * @return {(Promise|undefined)}
       * @private
       */
      _chainOrCall(promise, fn) {
        if (promise && promise.then && typeof promise.then === "function") {
          return promise.then(() => fn());
        }
        return fn();
      }
      /**
       *
       * @param {(Promise|undefined)} promise
       * @param {string} event
       * @return {(Promise|undefined)}
       * @private
       */
      _chainOrCallHooks(promise, event) {
        let result = promise;
        const hooks = [];
        this._getCommandAndAncestors().reverse().filter((cmd) => cmd._lifeCycleHooks[event] !== void 0).forEach((hookedCommand) => {
          hookedCommand._lifeCycleHooks[event].forEach((callback) => {
            hooks.push({ hookedCommand, callback });
          });
        });
        if (event === "postAction") {
          hooks.reverse();
        }
        hooks.forEach((hookDetail) => {
          result = this._chainOrCall(result, () => {
            return hookDetail.callback(hookDetail.hookedCommand, this);
          });
        });
        return result;
      }
      /**
       *
       * @param {(Promise|undefined)} promise
       * @param {Command} subCommand
       * @param {string} event
       * @return {(Promise|undefined)}
       * @private
       */
      _chainOrCallSubCommandHook(promise, subCommand, event) {
        let result = promise;
        if (this._lifeCycleHooks[event] !== void 0) {
          this._lifeCycleHooks[event].forEach((hook) => {
            result = this._chainOrCall(result, () => {
              return hook(this, subCommand);
            });
          });
        }
        return result;
      }
      /**
       * Process arguments in context of this command.
       * Returns action result, in case it is a promise.
       *
       * @private
       */
      _parseCommand(operands, unknown) {
        const parsed = this.parseOptions(unknown);
        this._parseOptionsEnv();
        this._parseOptionsImplied();
        operands = operands.concat(parsed.operands);
        unknown = parsed.unknown;
        this.args = operands.concat(unknown);
        if (operands && this._findCommand(operands[0])) {
          return this._dispatchSubcommand(operands[0], operands.slice(1), unknown);
        }
        if (this._getHelpCommand() && operands[0] === this._getHelpCommand().name()) {
          return this._dispatchHelpCommand(operands[1]);
        }
        if (this._defaultCommandName) {
          this._outputHelpIfRequested(unknown);
          return this._dispatchSubcommand(
            this._defaultCommandName,
            operands,
            unknown
          );
        }
        if (this.commands.length && this.args.length === 0 && !this._actionHandler && !this._defaultCommandName) {
          this.help({ error: true });
        }
        this._outputHelpIfRequested(parsed.unknown);
        this._checkForMissingMandatoryOptions();
        this._checkForConflictingOptions();
        const checkForUnknownOptions = () => {
          if (parsed.unknown.length > 0) {
            this.unknownOption(parsed.unknown[0]);
          }
        };
        const commandEvent = `command:${this.name()}`;
        if (this._actionHandler) {
          checkForUnknownOptions();
          this._processArguments();
          let promiseChain;
          promiseChain = this._chainOrCallHooks(promiseChain, "preAction");
          promiseChain = this._chainOrCall(
            promiseChain,
            () => this._actionHandler(this.processedArgs)
          );
          if (this.parent) {
            promiseChain = this._chainOrCall(promiseChain, () => {
              this.parent.emit(commandEvent, operands, unknown);
            });
          }
          promiseChain = this._chainOrCallHooks(promiseChain, "postAction");
          return promiseChain;
        }
        if (this.parent && this.parent.listenerCount(commandEvent)) {
          checkForUnknownOptions();
          this._processArguments();
          this.parent.emit(commandEvent, operands, unknown);
        } else if (operands.length) {
          if (this._findCommand("*")) {
            return this._dispatchSubcommand("*", operands, unknown);
          }
          if (this.listenerCount("command:*")) {
            this.emit("command:*", operands, unknown);
          } else if (this.commands.length) {
            this.unknownCommand();
          } else {
            checkForUnknownOptions();
            this._processArguments();
          }
        } else if (this.commands.length) {
          checkForUnknownOptions();
          this.help({ error: true });
        } else {
          checkForUnknownOptions();
          this._processArguments();
        }
      }
      /**
       * Find matching command.
       *
       * @private
       * @return {Command | undefined}
       */
      _findCommand(name) {
        if (!name) return void 0;
        return this.commands.find(
          (cmd) => cmd._name === name || cmd._aliases.includes(name)
        );
      }
      /**
       * Return an option matching `arg` if any.
       *
       * @param {string} arg
       * @return {Option}
       * @package
       */
      _findOption(arg) {
        return this.options.find((option) => option.is(arg));
      }
      /**
       * Display an error message if a mandatory option does not have a value.
       * Called after checking for help flags in leaf subcommand.
       *
       * @private
       */
      _checkForMissingMandatoryOptions() {
        this._getCommandAndAncestors().forEach((cmd) => {
          cmd.options.forEach((anOption) => {
            if (anOption.mandatory && cmd.getOptionValue(anOption.attributeName()) === void 0) {
              cmd.missingMandatoryOptionValue(anOption);
            }
          });
        });
      }
      /**
       * Display an error message if conflicting options are used together in this.
       *
       * @private
       */
      _checkForConflictingLocalOptions() {
        const definedNonDefaultOptions = this.options.filter((option) => {
          const optionKey = option.attributeName();
          if (this.getOptionValue(optionKey) === void 0) {
            return false;
          }
          return this.getOptionValueSource(optionKey) !== "default";
        });
        const optionsWithConflicting = definedNonDefaultOptions.filter(
          (option) => option.conflictsWith.length > 0
        );
        optionsWithConflicting.forEach((option) => {
          const conflictingAndDefined = definedNonDefaultOptions.find(
            (defined) => option.conflictsWith.includes(defined.attributeName())
          );
          if (conflictingAndDefined) {
            this._conflictingOption(option, conflictingAndDefined);
          }
        });
      }
      /**
       * Display an error message if conflicting options are used together.
       * Called after checking for help flags in leaf subcommand.
       *
       * @private
       */
      _checkForConflictingOptions() {
        this._getCommandAndAncestors().forEach((cmd) => {
          cmd._checkForConflictingLocalOptions();
        });
      }
      /**
       * Parse options from `argv` removing known options,
       * and return argv split into operands and unknown arguments.
       *
       * Examples:
       *
       *     argv => operands, unknown
       *     --known kkk op => [op], []
       *     op --known kkk => [op], []
       *     sub --unknown uuu op => [sub], [--unknown uuu op]
       *     sub -- --unknown uuu op => [sub --unknown uuu op], []
       *
       * @param {string[]} argv
       * @return {{operands: string[], unknown: string[]}}
       */
      parseOptions(argv) {
        const operands = [];
        const unknown = [];
        let dest = operands;
        const args = argv.slice();
        function maybeOption(arg) {
          return arg.length > 1 && arg[0] === "-";
        }
        let activeVariadicOption = null;
        while (args.length) {
          const arg = args.shift();
          if (arg === "--") {
            if (dest === unknown) dest.push(arg);
            dest.push(...args);
            break;
          }
          if (activeVariadicOption && !maybeOption(arg)) {
            this.emit(`option:${activeVariadicOption.name()}`, arg);
            continue;
          }
          activeVariadicOption = null;
          if (maybeOption(arg)) {
            const option = this._findOption(arg);
            if (option) {
              if (option.required) {
                const value = args.shift();
                if (value === void 0) this.optionMissingArgument(option);
                this.emit(`option:${option.name()}`, value);
              } else if (option.optional) {
                let value = null;
                if (args.length > 0 && !maybeOption(args[0])) {
                  value = args.shift();
                }
                this.emit(`option:${option.name()}`, value);
              } else {
                this.emit(`option:${option.name()}`);
              }
              activeVariadicOption = option.variadic ? option : null;
              continue;
            }
          }
          if (arg.length > 2 && arg[0] === "-" && arg[1] !== "-") {
            const option = this._findOption(`-${arg[1]}`);
            if (option) {
              if (option.required || option.optional && this._combineFlagAndOptionalValue) {
                this.emit(`option:${option.name()}`, arg.slice(2));
              } else {
                this.emit(`option:${option.name()}`);
                args.unshift(`-${arg.slice(2)}`);
              }
              continue;
            }
          }
          if (/^--[^=]+=/.test(arg)) {
            const index = arg.indexOf("=");
            const option = this._findOption(arg.slice(0, index));
            if (option && (option.required || option.optional)) {
              this.emit(`option:${option.name()}`, arg.slice(index + 1));
              continue;
            }
          }
          if (maybeOption(arg)) {
            dest = unknown;
          }
          if ((this._enablePositionalOptions || this._passThroughOptions) && operands.length === 0 && unknown.length === 0) {
            if (this._findCommand(arg)) {
              operands.push(arg);
              if (args.length > 0) unknown.push(...args);
              break;
            } else if (this._getHelpCommand() && arg === this._getHelpCommand().name()) {
              operands.push(arg);
              if (args.length > 0) operands.push(...args);
              break;
            } else if (this._defaultCommandName) {
              unknown.push(arg);
              if (args.length > 0) unknown.push(...args);
              break;
            }
          }
          if (this._passThroughOptions) {
            dest.push(arg);
            if (args.length > 0) dest.push(...args);
            break;
          }
          dest.push(arg);
        }
        return { operands, unknown };
      }
      /**
       * Return an object containing local option values as key-value pairs.
       *
       * @return {object}
       */
      opts() {
        if (this._storeOptionsAsProperties) {
          const result = {};
          const len = this.options.length;
          for (let i = 0; i < len; i++) {
            const key = this.options[i].attributeName();
            result[key] = key === this._versionOptionName ? this._version : this[key];
          }
          return result;
        }
        return this._optionValues;
      }
      /**
       * Return an object containing merged local and global option values as key-value pairs.
       *
       * @return {object}
       */
      optsWithGlobals() {
        return this._getCommandAndAncestors().reduce(
          (combinedOptions, cmd) => Object.assign(combinedOptions, cmd.opts()),
          {}
        );
      }
      /**
       * Display error message and exit (or call exitOverride).
       *
       * @param {string} message
       * @param {object} [errorOptions]
       * @param {string} [errorOptions.code] - an id string representing the error
       * @param {number} [errorOptions.exitCode] - used with process.exit
       */
      error(message, errorOptions) {
        this._outputConfiguration.outputError(
          `${message}
`,
          this._outputConfiguration.writeErr
        );
        if (typeof this._showHelpAfterError === "string") {
          this._outputConfiguration.writeErr(`${this._showHelpAfterError}
`);
        } else if (this._showHelpAfterError) {
          this._outputConfiguration.writeErr("\n");
          this.outputHelp({ error: true });
        }
        const config = errorOptions || {};
        const exitCode = config.exitCode || 1;
        const code = config.code || "commander.error";
        this._exit(exitCode, code, message);
      }
      /**
       * Apply any option related environment variables, if option does
       * not have a value from cli or client code.
       *
       * @private
       */
      _parseOptionsEnv() {
        this.options.forEach((option) => {
          if (option.envVar && option.envVar in process2.env) {
            const optionKey = option.attributeName();
            if (this.getOptionValue(optionKey) === void 0 || ["default", "config", "env"].includes(
              this.getOptionValueSource(optionKey)
            )) {
              if (option.required || option.optional) {
                this.emit(`optionEnv:${option.name()}`, process2.env[option.envVar]);
              } else {
                this.emit(`optionEnv:${option.name()}`);
              }
            }
          }
        });
      }
      /**
       * Apply any implied option values, if option is undefined or default value.
       *
       * @private
       */
      _parseOptionsImplied() {
        const dualHelper = new DualOptions(this.options);
        const hasCustomOptionValue = (optionKey) => {
          return this.getOptionValue(optionKey) !== void 0 && !["default", "implied"].includes(this.getOptionValueSource(optionKey));
        };
        this.options.filter(
          (option) => option.implied !== void 0 && hasCustomOptionValue(option.attributeName()) && dualHelper.valueFromOption(
            this.getOptionValue(option.attributeName()),
            option
          )
        ).forEach((option) => {
          Object.keys(option.implied).filter((impliedKey) => !hasCustomOptionValue(impliedKey)).forEach((impliedKey) => {
            this.setOptionValueWithSource(
              impliedKey,
              option.implied[impliedKey],
              "implied"
            );
          });
        });
      }
      /**
       * Argument `name` is missing.
       *
       * @param {string} name
       * @private
       */
      missingArgument(name) {
        const message = `error: missing required argument '${name}'`;
        this.error(message, { code: "commander.missingArgument" });
      }
      /**
       * `Option` is missing an argument.
       *
       * @param {Option} option
       * @private
       */
      optionMissingArgument(option) {
        const message = `error: option '${option.flags}' argument missing`;
        this.error(message, { code: "commander.optionMissingArgument" });
      }
      /**
       * `Option` does not have a value, and is a mandatory option.
       *
       * @param {Option} option
       * @private
       */
      missingMandatoryOptionValue(option) {
        const message = `error: required option '${option.flags}' not specified`;
        this.error(message, { code: "commander.missingMandatoryOptionValue" });
      }
      /**
       * `Option` conflicts with another option.
       *
       * @param {Option} option
       * @param {Option} conflictingOption
       * @private
       */
      _conflictingOption(option, conflictingOption) {
        const findBestOptionFromValue = (option2) => {
          const optionKey = option2.attributeName();
          const optionValue = this.getOptionValue(optionKey);
          const negativeOption = this.options.find(
            (target) => target.negate && optionKey === target.attributeName()
          );
          const positiveOption = this.options.find(
            (target) => !target.negate && optionKey === target.attributeName()
          );
          if (negativeOption && (negativeOption.presetArg === void 0 && optionValue === false || negativeOption.presetArg !== void 0 && optionValue === negativeOption.presetArg)) {
            return negativeOption;
          }
          return positiveOption || option2;
        };
        const getErrorMessage = (option2) => {
          const bestOption = findBestOptionFromValue(option2);
          const optionKey = bestOption.attributeName();
          const source = this.getOptionValueSource(optionKey);
          if (source === "env") {
            return `environment variable '${bestOption.envVar}'`;
          }
          return `option '${bestOption.flags}'`;
        };
        const message = `error: ${getErrorMessage(option)} cannot be used with ${getErrorMessage(conflictingOption)}`;
        this.error(message, { code: "commander.conflictingOption" });
      }
      /**
       * Unknown option `flag`.
       *
       * @param {string} flag
       * @private
       */
      unknownOption(flag) {
        if (this._allowUnknownOption) return;
        let suggestion = "";
        if (flag.startsWith("--") && this._showSuggestionAfterError) {
          let candidateFlags = [];
          let command = this;
          do {
            const moreFlags = command.createHelp().visibleOptions(command).filter((option) => option.long).map((option) => option.long);
            candidateFlags = candidateFlags.concat(moreFlags);
            command = command.parent;
          } while (command && !command._enablePositionalOptions);
          suggestion = suggestSimilar(flag, candidateFlags);
        }
        const message = `error: unknown option '${flag}'${suggestion}`;
        this.error(message, { code: "commander.unknownOption" });
      }
      /**
       * Excess arguments, more than expected.
       *
       * @param {string[]} receivedArgs
       * @private
       */
      _excessArguments(receivedArgs) {
        if (this._allowExcessArguments) return;
        const expected = this.registeredArguments.length;
        const s = expected === 1 ? "" : "s";
        const forSubcommand = this.parent ? ` for '${this.name()}'` : "";
        const message = `error: too many arguments${forSubcommand}. Expected ${expected} argument${s} but got ${receivedArgs.length}.`;
        this.error(message, { code: "commander.excessArguments" });
      }
      /**
       * Unknown command.
       *
       * @private
       */
      unknownCommand() {
        const unknownName = this.args[0];
        let suggestion = "";
        if (this._showSuggestionAfterError) {
          const candidateNames = [];
          this.createHelp().visibleCommands(this).forEach((command) => {
            candidateNames.push(command.name());
            if (command.alias()) candidateNames.push(command.alias());
          });
          suggestion = suggestSimilar(unknownName, candidateNames);
        }
        const message = `error: unknown command '${unknownName}'${suggestion}`;
        this.error(message, { code: "commander.unknownCommand" });
      }
      /**
       * Get or set the program version.
       *
       * This method auto-registers the "-V, --version" option which will print the version number.
       *
       * You can optionally supply the flags and description to override the defaults.
       *
       * @param {string} [str]
       * @param {string} [flags]
       * @param {string} [description]
       * @return {(this | string | undefined)} `this` command for chaining, or version string if no arguments
       */
      version(str, flags, description) {
        if (str === void 0) return this._version;
        this._version = str;
        flags = flags || "-V, --version";
        description = description || "output the version number";
        const versionOption = this.createOption(flags, description);
        this._versionOptionName = versionOption.attributeName();
        this._registerOption(versionOption);
        this.on("option:" + versionOption.name(), () => {
          this._outputConfiguration.writeOut(`${str}
`);
          this._exit(0, "commander.version", str);
        });
        return this;
      }
      /**
       * Set the description.
       *
       * @param {string} [str]
       * @param {object} [argsDescription]
       * @return {(string|Command)}
       */
      description(str, argsDescription) {
        if (str === void 0 && argsDescription === void 0)
          return this._description;
        this._description = str;
        if (argsDescription) {
          this._argsDescription = argsDescription;
        }
        return this;
      }
      /**
       * Set the summary. Used when listed as subcommand of parent.
       *
       * @param {string} [str]
       * @return {(string|Command)}
       */
      summary(str) {
        if (str === void 0) return this._summary;
        this._summary = str;
        return this;
      }
      /**
       * Set an alias for the command.
       *
       * You may call more than once to add multiple aliases. Only the first alias is shown in the auto-generated help.
       *
       * @param {string} [alias]
       * @return {(string|Command)}
       */
      alias(alias) {
        if (alias === void 0) return this._aliases[0];
        let command = this;
        if (this.commands.length !== 0 && this.commands[this.commands.length - 1]._executableHandler) {
          command = this.commands[this.commands.length - 1];
        }
        if (alias === command._name)
          throw new Error("Command alias can't be the same as its name");
        const matchingCommand = this.parent?._findCommand(alias);
        if (matchingCommand) {
          const existingCmd = [matchingCommand.name()].concat(matchingCommand.aliases()).join("|");
          throw new Error(
            `cannot add alias '${alias}' to command '${this.name()}' as already have command '${existingCmd}'`
          );
        }
        command._aliases.push(alias);
        return this;
      }
      /**
       * Set aliases for the command.
       *
       * Only the first alias is shown in the auto-generated help.
       *
       * @param {string[]} [aliases]
       * @return {(string[]|Command)}
       */
      aliases(aliases) {
        if (aliases === void 0) return this._aliases;
        aliases.forEach((alias) => this.alias(alias));
        return this;
      }
      /**
       * Set / get the command usage `str`.
       *
       * @param {string} [str]
       * @return {(string|Command)}
       */
      usage(str) {
        if (str === void 0) {
          if (this._usage) return this._usage;
          const args = this.registeredArguments.map((arg) => {
            return humanReadableArgName(arg);
          });
          return [].concat(
            this.options.length || this._helpOption !== null ? "[options]" : [],
            this.commands.length ? "[command]" : [],
            this.registeredArguments.length ? args : []
          ).join(" ");
        }
        this._usage = str;
        return this;
      }
      /**
       * Get or set the name of the command.
       *
       * @param {string} [str]
       * @return {(string|Command)}
       */
      name(str) {
        if (str === void 0) return this._name;
        this._name = str;
        return this;
      }
      /**
       * Set the name of the command from script filename, such as process.argv[1],
       * or require.main.filename, or __filename.
       *
       * (Used internally and public although not documented in README.)
       *
       * @example
       * program.nameFromFilename(require.main.filename);
       *
       * @param {string} filename
       * @return {Command}
       */
      nameFromFilename(filename) {
        this._name = path11.basename(filename, path11.extname(filename));
        return this;
      }
      /**
       * Get or set the directory for searching for executable subcommands of this command.
       *
       * @example
       * program.executableDir(__dirname);
       * // or
       * program.executableDir('subcommands');
       *
       * @param {string} [path]
       * @return {(string|null|Command)}
       */
      executableDir(path12) {
        if (path12 === void 0) return this._executableDir;
        this._executableDir = path12;
        return this;
      }
      /**
       * Return program help documentation.
       *
       * @param {{ error: boolean }} [contextOptions] - pass {error:true} to wrap for stderr instead of stdout
       * @return {string}
       */
      helpInformation(contextOptions) {
        const helper = this.createHelp();
        if (helper.helpWidth === void 0) {
          helper.helpWidth = contextOptions && contextOptions.error ? this._outputConfiguration.getErrHelpWidth() : this._outputConfiguration.getOutHelpWidth();
        }
        return helper.formatHelp(this, helper);
      }
      /**
       * @private
       */
      _getHelpContext(contextOptions) {
        contextOptions = contextOptions || {};
        const context = { error: !!contextOptions.error };
        let write;
        if (context.error) {
          write = (arg) => this._outputConfiguration.writeErr(arg);
        } else {
          write = (arg) => this._outputConfiguration.writeOut(arg);
        }
        context.write = contextOptions.write || write;
        context.command = this;
        return context;
      }
      /**
       * Output help information for this command.
       *
       * Outputs built-in help, and custom text added using `.addHelpText()`.
       *
       * @param {{ error: boolean } | Function} [contextOptions] - pass {error:true} to write to stderr instead of stdout
       */
      outputHelp(contextOptions) {
        let deprecatedCallback;
        if (typeof contextOptions === "function") {
          deprecatedCallback = contextOptions;
          contextOptions = void 0;
        }
        const context = this._getHelpContext(contextOptions);
        this._getCommandAndAncestors().reverse().forEach((command) => command.emit("beforeAllHelp", context));
        this.emit("beforeHelp", context);
        let helpInformation = this.helpInformation(context);
        if (deprecatedCallback) {
          helpInformation = deprecatedCallback(helpInformation);
          if (typeof helpInformation !== "string" && !Buffer.isBuffer(helpInformation)) {
            throw new Error("outputHelp callback must return a string or a Buffer");
          }
        }
        context.write(helpInformation);
        if (this._getHelpOption()?.long) {
          this.emit(this._getHelpOption().long);
        }
        this.emit("afterHelp", context);
        this._getCommandAndAncestors().forEach(
          (command) => command.emit("afterAllHelp", context)
        );
      }
      /**
       * You can pass in flags and a description to customise the built-in help option.
       * Pass in false to disable the built-in help option.
       *
       * @example
       * program.helpOption('-?, --help' 'show help'); // customise
       * program.helpOption(false); // disable
       *
       * @param {(string | boolean)} flags
       * @param {string} [description]
       * @return {Command} `this` command for chaining
       */
      helpOption(flags, description) {
        if (typeof flags === "boolean") {
          if (flags) {
            this._helpOption = this._helpOption ?? void 0;
          } else {
            this._helpOption = null;
          }
          return this;
        }
        flags = flags ?? "-h, --help";
        description = description ?? "display help for command";
        this._helpOption = this.createOption(flags, description);
        return this;
      }
      /**
       * Lazy create help option.
       * Returns null if has been disabled with .helpOption(false).
       *
       * @returns {(Option | null)} the help option
       * @package
       */
      _getHelpOption() {
        if (this._helpOption === void 0) {
          this.helpOption(void 0, void 0);
        }
        return this._helpOption;
      }
      /**
       * Supply your own option to use for the built-in help option.
       * This is an alternative to using helpOption() to customise the flags and description etc.
       *
       * @param {Option} option
       * @return {Command} `this` command for chaining
       */
      addHelpOption(option) {
        this._helpOption = option;
        return this;
      }
      /**
       * Output help information and exit.
       *
       * Outputs built-in help, and custom text added using `.addHelpText()`.
       *
       * @param {{ error: boolean }} [contextOptions] - pass {error:true} to write to stderr instead of stdout
       */
      help(contextOptions) {
        this.outputHelp(contextOptions);
        let exitCode = process2.exitCode || 0;
        if (exitCode === 0 && contextOptions && typeof contextOptions !== "function" && contextOptions.error) {
          exitCode = 1;
        }
        this._exit(exitCode, "commander.help", "(outputHelp)");
      }
      /**
       * Add additional text to be displayed with the built-in help.
       *
       * Position is 'before' or 'after' to affect just this command,
       * and 'beforeAll' or 'afterAll' to affect this command and all its subcommands.
       *
       * @param {string} position - before or after built-in help
       * @param {(string | Function)} text - string to add, or a function returning a string
       * @return {Command} `this` command for chaining
       */
      addHelpText(position, text) {
        const allowedValues = ["beforeAll", "before", "after", "afterAll"];
        if (!allowedValues.includes(position)) {
          throw new Error(`Unexpected value for position to addHelpText.
Expecting one of '${allowedValues.join("', '")}'`);
        }
        const helpEvent = `${position}Help`;
        this.on(helpEvent, (context) => {
          let helpStr;
          if (typeof text === "function") {
            helpStr = text({ error: context.error, command: context.command });
          } else {
            helpStr = text;
          }
          if (helpStr) {
            context.write(`${helpStr}
`);
          }
        });
        return this;
      }
      /**
       * Output help information if help flags specified
       *
       * @param {Array} args - array of options to search for help flags
       * @private
       */
      _outputHelpIfRequested(args) {
        const helpOption = this._getHelpOption();
        const helpRequested = helpOption && args.find((arg) => helpOption.is(arg));
        if (helpRequested) {
          this.outputHelp();
          this._exit(0, "commander.helpDisplayed", "(outputHelp)");
        }
      }
    };
    function incrementNodeInspectorPort(args) {
      return args.map((arg) => {
        if (!arg.startsWith("--inspect")) {
          return arg;
        }
        let debugOption;
        let debugHost = "127.0.0.1";
        let debugPort = "9229";
        let match;
        if ((match = arg.match(/^(--inspect(-brk)?)$/)) !== null) {
          debugOption = match[1];
        } else if ((match = arg.match(/^(--inspect(-brk|-port)?)=([^:]+)$/)) !== null) {
          debugOption = match[1];
          if (/^\d+$/.test(match[3])) {
            debugPort = match[3];
          } else {
            debugHost = match[3];
          }
        } else if ((match = arg.match(/^(--inspect(-brk|-port)?)=([^:]+):(\d+)$/)) !== null) {
          debugOption = match[1];
          debugHost = match[3];
          debugPort = match[4];
        }
        if (debugOption && debugPort !== "0") {
          return `${debugOption}=${debugHost}:${parseInt(debugPort) + 1}`;
        }
        return arg;
      });
    }
    exports.Command = Command2;
  }
});

// node_modules/commander/index.js
var require_commander = __commonJS({
  "node_modules/commander/index.js"(exports) {
    var { Argument: Argument2 } = require_argument();
    var { Command: Command2 } = require_command();
    var { CommanderError: CommanderError2, InvalidArgumentError: InvalidArgumentError2 } = require_error();
    var { Help: Help2 } = require_help();
    var { Option: Option2 } = require_option();
    exports.program = new Command2();
    exports.createCommand = (name) => new Command2(name);
    exports.createOption = (flags, description) => new Option2(flags, description);
    exports.createArgument = (name, description) => new Argument2(name, description);
    exports.Command = Command2;
    exports.Option = Option2;
    exports.Argument = Argument2;
    exports.Help = Help2;
    exports.CommanderError = CommanderError2;
    exports.InvalidArgumentError = InvalidArgumentError2;
    exports.InvalidOptionArgumentError = InvalidArgumentError2;
  }
});

// src/bootstrap.ts
import { spawnSync } from "node:child_process";
if (!process.execArgv.includes("--liftoff-only")) {
  const r = spawnSync(
    process.execPath,
    ["--liftoff-only", ...process.argv.slice(1)],
    { stdio: "inherit" }
  );
  process.exit(r.status ?? 1);
}

// src/cli.ts
import path10 from "node:path";
import fs9 from "node:fs";
import os2 from "node:os";
import { readFileSync } from "node:fs";

// node_modules/commander/esm.mjs
var import_index = __toESM(require_commander(), 1);
var {
  program,
  createCommand,
  createArgument,
  createOption,
  CommanderError,
  InvalidArgumentError,
  InvalidOptionArgumentError,
  // deprecated old name
  Command,
  Argument,
  Option,
  Help
} = import_index.default;

// src/index.ts
import fs8 from "node:fs";
import path9 from "node:path";
import { spawnSync as spawnSync3 } from "node:child_process";

// src/config.ts
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
var DEFAULTS = {
  // One global index under the user's home dir by default, so every project is
  // registered as a repo in a single store (the Python venv + model are
  // provisioned once, not per project). Override per-project with a
  // ./codeseekr.config.json `dataDir` or the CODESEEKR_DATA_DIR env var.
  dataDir: path.join(os.homedir(), ".codeseekr"),
  embedding: {
    // Qwen3-Embedding-0.6B (8-bit MLX): Apache 2.0, 100+ query languages
    // (Spanish included), code in training, MRL dims 32-1024. Swapping models
    // requires a full re-embed of existing indexes (`reindex -f` after wiping,
    // or a fresh data dir) — stored vectors carry the old model's affixes/dims.
    model: "mlx-community/Qwen3-Embedding-0.6B-8bit",
    python: "python3",
    autoSetup: true,
    batchSize: 16,
    maxLength: 1024,
    // Per-verb instruction channel (qwen-instruct style only): search retrieves
    // code implementing described functionality; similar/dupes retrieve code
    // equivalent to an example snippet.
    queryInstruction: "Given a code search query, retrieve code chunks implementing the described functionality",
    similarInstruction: "Given a code snippet, retrieve code chunks that are functionally equivalent or closely related to it",
    promptStyle: "auto",
    warmServer: true,
    idleTimeoutMs: 18e4,
    // ~650k chunks at 768 dims fit in 2 GB; prune keeps it bounded.
    cache: {
      enabled: true,
      maxAgeDays: 90,
      maxBytes: 2e9
    }
  },
  chunking: {
    maxChars: 1800,
    minChars: 24
  },
  search: {
    autoRefresh: true,
    candidates: 50,
    rrfK: 60,
    maxPerFile: 2,
    docPenalty: 0.55,
    testPenalty: 0.7,
    maxBlockLines: 80
  }
};
function loadConfig(overrides = {}) {
  const cfg = structuredClone(DEFAULTS);
  for (const file of [
    path.join(os.homedir(), ".codeseekr", "config.json"),
    path.join(process.cwd(), "codeseekr.config.json")
  ]) {
    if (fs.existsSync(file)) {
      try {
        deepMerge(cfg, JSON.parse(fs.readFileSync(file, "utf8")));
      } catch (err) {
        console.warn(`codeseekr: ignoring invalid config ${file}: ${err.message}`);
      }
    }
  }
  const env = process.env;
  if (env.CODESEEKR_DATA_DIR) cfg.dataDir = env.CODESEEKR_DATA_DIR;
  if (env.CODESEEKR_MODEL) cfg.embedding.model = env.CODESEEKR_MODEL;
  if (env.CODESEEKR_PROMPT_STYLE && /^(auto|qwen-instruct|e5|gemma|plain)$/.test(env.CODESEEKR_PROMPT_STYLE)) {
    cfg.embedding.promptStyle = env.CODESEEKR_PROMPT_STYLE;
  }
  if (env.CODESEEKR_PYTHON) cfg.embedding.python = env.CODESEEKR_PYTHON;
  if (env.CODESEEKR_AUTO_SETUP) cfg.embedding.autoSetup = !/^(0|false|no)$/i.test(env.CODESEEKR_AUTO_SETUP);
  if (env.CODESEEKR_WARM_SERVER) cfg.embedding.warmServer = !/^(0|false|no)$/i.test(env.CODESEEKR_WARM_SERVER);
  if (env.CODESEEKR_AUTO_REFRESH) cfg.search.autoRefresh = !/^(0|false|no)$/i.test(env.CODESEEKR_AUTO_REFRESH);
  if (env.CODESEEKR_EMBED_IDLE_MS) {
    const ms = Number(env.CODESEEKR_EMBED_IDLE_MS);
    if (Number.isFinite(ms) && ms >= 0) cfg.embedding.idleTimeoutMs = ms;
  }
  deepMerge(cfg, overrides);
  cfg.dataDir = path.resolve(cfg.dataDir);
  return cfg;
}
function dbPath(cfg) {
  return path.join(cfg.dataDir, "seekr.db");
}
function deepMerge(target, source) {
  if (!source || typeof source !== "object") return;
  for (const [key, value] of Object.entries(source)) {
    if (value === void 0) continue;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      if (typeof target[key] !== "object" || target[key] === null) target[key] = {};
      deepMerge(target[key], value);
    } else {
      target[key] = value;
    }
  }
}

// src/storage/store.ts
import fs2 from "node:fs";
import path2 from "node:path";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
function vecToBlob(v) {
  return Buffer.from(new Float32Array(v).buffer);
}
var STRUCTURAL_VERSION = 3;
var Store = class {
  db;
  vectorReady = false;
  dims = 0;
  constructor(dbFile) {
    fs2.mkdirSync(path2.dirname(dbFile), { recursive: true });
    this.db = new Database(dbFile);
    sqliteVec.load(this.db);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.pragma("synchronous = NORMAL");
    this.initSchema();
  }
  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS repos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        path TEXT NOT NULL UNIQUE,
        added_at INTEGER NOT NULL,
        skip_exts TEXT,
        excludes TEXT
      );
      CREATE TABLE IF NOT EXISTS files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        rel_path TEXT NOT NULL,
        hash TEXT NOT NULL,
        mtime INTEGER NOT NULL,
        size INTEGER,
        indexed_at INTEGER NOT NULL,
        UNIQUE (repo_id, rel_path)
      );
      CREATE TABLE IF NOT EXISTS chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        rel_path TEXT NOT NULL,
        language TEXT NOT NULL,
        start_line INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        symbol TEXT,
        kind TEXT NOT NULL,
        content TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chunks_file ON chunks(file_id);
      CREATE INDEX IF NOT EXISTS idx_chunks_repo ON chunks(repo_id);

      CREATE TABLE IF NOT EXISTS symbols (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        rel_path TEXT NOT NULL,
        name TEXT NOT NULL,
        name_path TEXT NOT NULL,
        kind TEXT NOT NULL,
        language TEXT NOT NULL,
        start_line INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        signature TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_symbols_name ON symbols(repo_id, name);
      CREATE INDEX IF NOT EXISTS idx_symbols_repo ON symbols(repo_id);
      CREATE INDEX IF NOT EXISTS idx_symbols_file ON symbols(file_id);

      CREATE TABLE IF NOT EXISTS call_edges (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo_id INTEGER NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
        file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        rel_path TEXT NOT NULL,
        callee_name TEXT NOT NULL,
        caller_name_path TEXT,
        line INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_calls_callee ON call_edges(repo_id, callee_name);
      CREATE INDEX IF NOT EXISTS idx_calls_loc ON call_edges(repo_id, rel_path, line);
      CREATE INDEX IF NOT EXISTS idx_calls_file ON call_edges(file_id);

      CREATE TABLE IF NOT EXISTS embed_cache (
        model        TEXT NOT NULL,
        text_hash    TEXT NOT NULL,
        dims         INTEGER NOT NULL,
        embedding    BLOB NOT NULL,
        created_at   INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL,
        PRIMARY KEY (model, text_hash)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS idx_embed_cache_lru ON embed_cache(last_used_at);

      CREATE VIRTUAL TABLE IF NOT EXISTS fts_chunks USING fts5(
        content,
        symbol,
        tokenize = 'unicode61'
      );
    `);
    const repoCols = new Set(
      this.db.prepare("PRAGMA table_info(repos)").all().map((c2) => c2.name)
    );
    if (!repoCols.has("skip_exts")) this.db.exec("ALTER TABLE repos ADD COLUMN skip_exts TEXT");
    if (!repoCols.has("excludes")) this.db.exec("ALTER TABLE repos ADD COLUMN excludes TEXT");
    const fileCols = new Set(
      this.db.prepare("PRAGMA table_info(files)").all().map((c2) => c2.name)
    );
    if (!fileCols.has("structural_version")) {
      this.db.exec("ALTER TABLE files ADD COLUMN structural_version INTEGER");
    }
    if (!fileCols.has("size")) {
      this.db.exec("ALTER TABLE files ADD COLUMN size INTEGER");
    }
    const storedDims = this.getMeta("embedding_dims");
    if (storedDims) {
      this.dims = Number(storedDims);
      this.ensureVectorTable(this.dims);
    }
    this.seedEmbedCacheOnce();
  }
  // ---- meta ---------------------------------------------------------------
  getMeta(key) {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    return row?.value;
  }
  setMeta(key, value) {
    this.db.prepare("INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }
  /**
   * Create the dense-vector table for a given dimensionality (idempotent).
   * Records the embedding model + dims so we can detect mismatches later.
   */
  ensureVectorTable(dims, model) {
    if (this.vectorReady && this.dims === dims) return;
    const existing = this.getMeta("embedding_dims");
    if (existing && Number(existing) !== dims) {
      throw new Error(
        `Index was built with ${existing}-dim embeddings (model ${this.getMeta(
          "embedding_model"
        )}). Current model produces ${dims}-dim vectors. Delete the data dir (.codeseekr) and re-index to rebuild.`
      );
    }
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS vec_chunks USING vec0(
        chunk_id INTEGER PRIMARY KEY,
        repo_id INTEGER PARTITION KEY,
        embedding FLOAT[${dims}] distance_metric=cosine
      );
    `);
    this.dims = dims;
    this.vectorReady = true;
    this.setMeta("embedding_dims", String(dims));
    if (model) this.setMeta("embedding_model", model);
  }
  /** Whether the dense-vector table exists (a full index has been embedded). */
  get hasVectors() {
    return this.vectorReady;
  }
  /** Dimensionality of the stored vectors (0 when nothing embedded yet). */
  get embeddingDims() {
    return this.dims;
  }
  // ---- repos --------------------------------------------------------------
  upsertRepo(name, repoPath) {
    const existing = this.getRepoByPath(repoPath);
    if (existing) return existing;
    const addedAt = Date.now();
    const info = this.db.prepare("INSERT INTO repos(name, path, added_at) VALUES(?, ?, ?)").run(name, repoPath, addedAt);
    return { id: Number(info.lastInsertRowid), name, path: repoPath, addedAt };
  }
  getRepoByPath(repoPath) {
    return this.mapRepo(
      this.db.prepare("SELECT * FROM repos WHERE path = ?").get(repoPath)
    );
  }
  getRepoByName(name) {
    return this.mapRepo(this.db.prepare("SELECT * FROM repos WHERE name = ?").get(name));
  }
  listRepos() {
    return this.db.prepare("SELECT * FROM repos ORDER BY name").all().map(
      (r) => this.mapRepo(r)
    );
  }
  /**
   * Persist a repo's index-filter settings so future `index`/`reindex`/drift
   * runs reuse them without the flags being repeated. Empty/undefined clears the
   * stored value (stored as NULL).
   */
  setRepoSettings(id, settings) {
    const enc = (v) => v && v.length ? JSON.stringify(v) : null;
    this.db.prepare("UPDATE repos SET skip_exts = ?, excludes = ? WHERE id = ?").run(enc(settings.skipExts), enc(settings.excludes), id);
  }
  removeRepo(id) {
    if (this.vectorReady) this.db.prepare("DELETE FROM vec_chunks WHERE repo_id = ?").run(BigInt(id));
    const ftsDelete = this.db.prepare("DELETE FROM fts_chunks WHERE rowid = ?");
    const ids = this.db.prepare("SELECT id FROM chunks WHERE repo_id = ?").all(id);
    const tx = this.db.transaction(() => {
      for (const { id: cid } of ids) ftsDelete.run(cid);
      this.db.prepare("DELETE FROM repos WHERE id = ?").run(id);
    });
    tx();
  }
  mapRepo(row) {
    if (!row) return void 0;
    return {
      id: row.id,
      name: row.name,
      path: row.path,
      addedAt: row.added_at,
      skipExts: parseJsonArray(row.skip_exts),
      excludes: parseJsonArray(row.excludes)
    };
  }
  // ---- incremental file tracking -----------------------------------------
  /**
   * Map of relPath -> file state for a repo. Feeds the changed-file predicate:
   * a file changed when the hash differs OR its structural_version is below
   * CURRENT (NULL/undefined counts as below). The (mtime, size) pair backs the
   * stat fast path — size is NULL on rows written before the column existed
   * (those hash once, then backfill) — and indexedAt feeds the racily-clean
   * guard. The hash stays the source of truth.
   */
  getFileState(repoId) {
    const rows = this.db.prepare("SELECT rel_path, hash, mtime, size, indexed_at, structural_version FROM files WHERE repo_id = ?").all(repoId);
    return new Map(
      rows.map((r) => [
        r.rel_path,
        { hash: r.hash, mtime: r.mtime, size: r.size, indexedAt: r.indexed_at, structuralVersion: r.structural_version }
      ])
    );
  }
  /**
   * Refresh a file's stat columns after its hash proved it unchanged (touched
   * but identical, or a pre-`size` row being backfilled): future runs can then
   * trust the (mtime, size) fast path and skip reading the file entirely.
   * Bumps indexed_at so the racily-clean guard ages out. Touches no chunk,
   * FTS, symbol, or vector rows.
   */
  updateFileStat(repoId, relPath, mtime, size) {
    this.db.prepare("UPDATE files SET mtime = ?, size = ?, indexed_at = ? WHERE repo_id = ? AND rel_path = ?").run(mtime, size, Date.now(), repoId, relPath);
  }
  /**
   * Replace all rows for one file: delete old chunk/vec/fts/symbol/call rows,
   * then insert the freshly chunked structural set (chunks + FTS + symbols +
   * call_edges). Embeddings are NOT written here — phase 2 fills vec_chunks via
   * insertEmbeddings. Runs in a single transaction. Stamps the current
   * structural_version so the file is not re-parsed until the version bumps.
   */
  replaceFileChunks(repoId, relPath, hash, mtime, chunks, structural = { symbols: [], callEdges: [] }) {
    const tx = this.db.transaction(() => {
      this.deleteFileRows(repoId, relPath);
      const fileInfo = this.db.prepare(
        `INSERT INTO files(repo_id, rel_path, hash, mtime, size, indexed_at, structural_version)
           VALUES(?, ?, ?, ?, ?, ?, ?)`
      ).run(repoId, relPath, hash, mtime, structural.size ?? null, Date.now(), STRUCTURAL_VERSION);
      const fileId = Number(fileInfo.lastInsertRowid);
      const insChunk = this.db.prepare(
        `INSERT INTO chunks(repo_id, file_id, rel_path, language, start_line, end_line, symbol, kind, content)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const insFts = this.db.prepare(
        "INSERT INTO fts_chunks(rowid, content, symbol) VALUES(?, ?, ?)"
      );
      for (const c2 of chunks) {
        const info = insChunk.run(
          repoId,
          fileId,
          c2.relPath,
          c2.language,
          c2.startLine,
          c2.endLine,
          c2.symbol ?? null,
          c2.kind,
          c2.content
        );
        const chunkId = Number(info.lastInsertRowid);
        insFts.run(chunkId, c2.content, c2.symbol ?? "");
      }
      const insSym = this.db.prepare(
        `INSERT INTO symbols(repo_id, file_id, rel_path, name, name_path, kind, language, start_line, end_line, signature)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const s of structural.symbols) {
        insSym.run(repoId, fileId, s.relPath, s.name, s.namePath, s.kind, s.language, s.startLine, s.endLine, s.signature ?? null);
      }
      const insEdge = this.db.prepare(
        `INSERT INTO call_edges(repo_id, file_id, rel_path, callee_name, caller_name_path, line)
         VALUES(?, ?, ?, ?, ?, ?)`
      );
      for (const e of structural.callEdges) {
        insEdge.run(repoId, fileId, e.relPath, e.calleeName, e.callerNamePath ?? null, e.line);
      }
    });
    tx();
  }
  /** Remove a file and all its rows (e.g. when deleted from disk). */
  deleteFile(repoId, relPath) {
    const tx = this.db.transaction(() => this.deleteFileRows(repoId, relPath));
    tx();
  }
  deleteFileRows(repoId, relPath) {
    const ids = this.db.prepare("SELECT id FROM chunks WHERE repo_id = ? AND rel_path = ?").all(repoId, relPath);
    const delVec = this.vectorReady ? this.db.prepare("DELETE FROM vec_chunks WHERE chunk_id = ?") : null;
    const delFts = this.db.prepare("DELETE FROM fts_chunks WHERE rowid = ?");
    for (const { id } of ids) {
      delVec?.run(BigInt(id));
      delFts.run(id);
    }
    this.db.prepare("DELETE FROM files WHERE repo_id = ? AND rel_path = ?").run(repoId, relPath);
  }
  // ---- phase 2: pending embeds --------------------------------------------
  /**
   * Chunk ids not yet in vec_chunks (derived pending set, D1). When the vec
   * table doesn't exist yet, every chunk is pending by definition. Optionally
   * scoped to a repo.
   */
  pendingChunkIds(repoId) {
    if (!this.vectorReady) {
      const rows2 = repoId != null ? this.db.prepare("SELECT id FROM chunks WHERE repo_id = ?").all(repoId) : this.db.prepare("SELECT id FROM chunks").all();
      return rows2.map((r) => r.id);
    }
    const rows = repoId != null ? this.db.prepare("SELECT id FROM chunks WHERE repo_id = ? AND id NOT IN (SELECT chunk_id FROM vec_chunks)").all(repoId) : this.db.prepare("SELECT id FROM chunks WHERE id NOT IN (SELECT chunk_id FROM vec_chunks)").all();
    return rows.map((r) => r.id);
  }
  /**
   * Pending chunk ids WITH their rel paths, for the prioritized backfill sort
   * (src embeds before tests before docs; the test regex is not expressible in
   * SQLite, so the sort itself happens in JS).
   */
  pendingChunkRefs(repoId) {
    const antiJoin = this.vectorReady ? " AND id NOT IN (SELECT chunk_id FROM vec_chunks)" : "";
    const rows = repoId != null ? this.db.prepare(`SELECT id, rel_path AS relPath FROM chunks WHERE repo_id = ?${antiJoin}`).all(repoId) : this.db.prepare(`SELECT id, rel_path AS relPath FROM chunks WHERE 1=1${antiJoin}`).all();
    return rows;
  }
  /** Count of chunks not yet embedded. */
  pendingCount(repoId) {
    return this.pendingChunkIds(repoId).length;
  }
  /** Fetch chunk bodies (for rebuilding embed text) for a set of ids. */
  getPendingChunks(ids) {
    if (ids.length === 0) return [];
    const out = [];
    for (const batch of chunked(ids, 500)) {
      const placeholders = batch.map(() => "?").join(",");
      const rows = this.db.prepare(`SELECT id, repo_id, rel_path, symbol, content FROM chunks WHERE id IN (${placeholders})`).all(...batch);
      for (const r of rows) {
        out.push({ id: r.id, repoId: r.repo_id, relPath: r.rel_path, symbol: r.symbol ?? void 0, content: r.content });
      }
    }
    return out;
  }
  /** Insert a batch of embeddings into vec_chunks (one transaction). */
  insertEmbeddings(rows) {
    if (rows.length === 0) return;
    if (!this.vectorReady) throw new Error("insertEmbeddings called before ensureVectorTable");
    const insVec = this.db.prepare("INSERT INTO vec_chunks(chunk_id, repo_id, embedding) VALUES(?, ?, ?)");
    const tx = this.db.transaction(() => {
      for (const r of rows) {
        insVec.run(BigInt(r.chunkId), BigInt(r.repoId), r.embedding);
      }
    });
    tx();
  }
  // ---- embed cache (schema owned here; completed in proposition 2) --------
  /** Lookup cached embeddings for the given text hashes; bumps last_used_at. */
  getCachedEmbeddings(model, hashes) {
    const out = /* @__PURE__ */ new Map();
    if (hashes.length === 0) return out;
    const now = Date.now();
    for (const batch of chunked(hashes, 500)) {
      const placeholders = batch.map(() => "?").join(",");
      const rows = this.db.prepare(`SELECT text_hash, dims, embedding FROM embed_cache WHERE model = ? AND text_hash IN (${placeholders})`).all(model, ...batch);
      const hit = [];
      for (const r of rows) {
        if (this.dims && r.dims !== this.dims) continue;
        out.set(r.text_hash, r.embedding);
        hit.push(r.text_hash);
      }
      if (hit.length) {
        const bump = this.db.prepare(
          `UPDATE embed_cache SET last_used_at = ? WHERE model = ? AND text_hash IN (${hit.map(() => "?").join(",")})`
        );
        bump.run(now, model, ...hit);
      }
    }
    return out;
  }
  /**
   * Insert cache rows for freshly-embedded texts. Existing rows are kept by
   * default; `replace: true` overwrites them (the `--no-cache` escape hatch
   * repairs suspected-corrupt entries this way).
   */
  putCachedEmbeddings(model, rows, opts = {}) {
    if (rows.length === 0) return;
    const now = Date.now();
    const verb = opts.replace ? "REPLACE" : "IGNORE";
    const ins = this.db.prepare(
      `INSERT OR ${verb} INTO embed_cache(model, text_hash, dims, embedding, created_at, last_used_at)
       VALUES(?, ?, ?, ?, ?, ?)`
    );
    const tx = this.db.transaction(() => {
      for (const r of rows) ins.run(model, r.hash, r.dims, r.embedding, now, now);
    });
    tx();
  }
  /**
   * Prune the embed cache: first drop entries unused for more than
   * `maxAgeDays`, then, if the cache still exceeds `maxBytes`, drop
   * oldest-used entries until it fits. Returns rows removed by each pass.
   */
  pruneEmbedCache(opts) {
    const cutoff = Date.now() - opts.maxAgeDays * 864e5;
    const byAge = this.db.prepare("DELETE FROM embed_cache WHERE last_used_at < ?").run(cutoff).changes;
    const bySize = this.db.prepare(
      `DELETE FROM embed_cache WHERE (model, text_hash) IN (
           SELECT model, text_hash FROM (
             SELECT model, text_hash,
                    SUM(LENGTH(embedding)) OVER (ORDER BY last_used_at DESC, text_hash) AS running
             FROM embed_cache
           ) WHERE running > ?
         )`
    ).run(opts.maxBytes).changes;
    return { byAge, bySize };
  }
  /** Truncate the embed cache entirely (purge --cache --all). */
  clearEmbedCache() {
    return this.db.prepare("DELETE FROM embed_cache").run().changes;
  }
  /** Number of dims cached for the given model (any row), or undefined. */
  cacheDimsFor(model) {
    const row = this.db.prepare("SELECT dims FROM embed_cache WHERE model = ? LIMIT 1").get(model);
    return row?.dims;
  }
  /**
   * D7 one-time seeding: for an already-embedded index, copy every existing
   * vec_chunks blob into embed_cache keyed by sha256 of the exact embed text,
   * so the structural re-parse reuses them. Guarded by a meta flag; pure SQLite
   * + hashing, no Python worker. The embed-text rebuild is injected by the
   * caller (indexer owns embedText + prompt style), keeping this store-agnostic.
   *
   * Run the one-time seeding if it hasn't happened yet and there are vectors to
   * seed from. MUST be called by the indexer at the START of an index run,
   * before any phase-1 structural writes: the re-parse goes through
   * replaceFileChunks -> deleteFileRows, which deletes the very vec rows this
   * seeds from. Idempotent (meta flag + INSERT OR IGNORE).
   */
  seedEmbedCacheFrom(model, rebuild, sha2562) {
    if (this.getMeta("embed_cache_seeded_v1") === "1") return 0;
    const storedModel = this.getMeta("embedding_model");
    if (storedModel && storedModel !== model) return 0;
    if (!this.vectorReady) {
      this.setMeta("embed_cache_seeded_v1", "1");
      return 0;
    }
    const rows = this.db.prepare(
      `SELECT c.rel_path AS relPath, c.symbol AS symbol, c.content AS content, v.embedding AS embedding
         FROM chunks c JOIN vec_chunks v ON v.chunk_id = c.id`
    ).all();
    let seeded = 0;
    const ins = this.db.prepare(
      `INSERT OR IGNORE INTO embed_cache(model, text_hash, dims, embedding, created_at, last_used_at)
       VALUES(?, ?, ?, ?, ?, ?)`
    );
    const now = Date.now();
    const tx = this.db.transaction(() => {
      for (const r of rows) {
        const text = rebuild(r.relPath, r.symbol ?? void 0, r.content);
        const hash = sha2562(text);
        const info = ins.run(model, hash, this.dims, r.embedding, now, now);
        if (info.changes > 0) seeded++;
      }
      this.setMeta("embed_cache_seeded_v1", "1");
    });
    tx();
    return seeded;
  }
  /** Called from initSchema — the actual seeding is deferred to the indexer
   *  (which owns embedText); here we only ensure the meta flag exists lazily. */
  seedEmbedCacheOnce() {
  }
  cacheStats() {
    const row = this.db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(embedding)), 0) AS bytes FROM embed_cache").get();
    return { entries: row.n, bytes: row.bytes };
  }
  // ---- structural queries (symbols / callers / context) -------------------
  /** Symbols matching an optional name pattern (SQL LIKE if it has %/_, else exact leaf). */
  querySymbols(opts) {
    const where = [];
    const params = [];
    if (opts.repoIds && opts.repoIds.length) {
      where.push(`s.repo_id IN (${opts.repoIds.map(() => "?").join(",")})`);
      params.push(...opts.repoIds);
    }
    if (opts.pattern) {
      if (opts.pattern.includes("%")) {
        where.push("(s.name LIKE ? OR s.name_path LIKE ?)");
        params.push(opts.pattern, opts.pattern);
      } else {
        where.push("(s.name = ? OR s.name_path = ?)");
        params.push(opts.pattern, opts.pattern);
      }
    }
    if (opts.kind) {
      where.push("s.kind = ?");
      params.push(opts.kind);
    }
    if (opts.language) {
      where.push("s.language = ?");
      params.push(opts.language);
    }
    if (opts.pathGlob) {
      where.push("s.rel_path GLOB ?");
      params.push(opts.pathGlob);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const rows = this.db.prepare(
      `SELECT s.*, r.name AS repo_name, r.path AS repo_path FROM symbols s
         JOIN repos r ON r.id = s.repo_id
         ${clause}
         ORDER BY s.rel_path, s.start_line
         LIMIT ?`
    ).all(...params, opts.limit);
    return rows.map((row) => this.rowToStoredSymbol(row));
  }
  /** Definitions of an exact leaf name within a repo set (context/callers). */
  getSymbolsByName(name, repoIds, limit) {
    return this.querySymbols({ repoIds, pattern: name, limit });
  }
  /**
   * Grouped callers of a callee leaf name, most-frequent group first. `limit`
   * caps the number of (caller, file) groups returned.
   */
  getCallersOf(callee, repoIds, limit) {
    const where = ["e.callee_name = ?"];
    const params = [callee];
    if (repoIds && repoIds.length) {
      where.push(`e.repo_id IN (${repoIds.map(() => "?").join(",")})`);
      params.push(...repoIds);
    }
    const rows = this.db.prepare(
      `SELECT e.repo_id AS repoId, r.name AS repoName, r.path AS repoPath,
                e.caller_name_path AS callerNamePath, e.rel_path AS relPath,
                MIN(e.line) AS line, COUNT(*) AS count
         FROM call_edges e JOIN repos r ON r.id = e.repo_id
         WHERE ${where.join(" AND ")}
         GROUP BY e.repo_id, e.caller_name_path, e.rel_path
         ORDER BY count DESC, relPath
         LIMIT ?`
    ).all(...params, limit);
    return rows.map(({ repoPath, ...g }) => ({ ...g, absPath: path2.join(repoPath, g.relPath) }));
  }
  /**
   * Innermost symbol whose span contains the given line range (fused search:
   * chunk → enclosing symbol-complete body). Smallest containing span wins, so
   * a method chunk resolves to its method, not the whole class.
   */
  getEnclosingSymbol(repoId, relPath, startLine, endLine) {
    const row = this.db.prepare(
      `SELECT s.*, r.name AS repo_name, r.path AS repo_path FROM symbols s
         JOIN repos r ON r.id = s.repo_id
         WHERE s.repo_id = ? AND s.rel_path = ? AND s.start_line <= ? AND s.end_line >= ?
         ORDER BY (s.end_line - s.start_line) ASC, s.start_line DESC
         LIMIT 1`
    ).get(repoId, relPath, startLine, endLine);
    return row ? this.rowToStoredSymbol(row) : void 0;
  }
  /** Distinct callee edges within a file's line range (context callees). */
  getCallEdgesInRange(repoId, relPath, startLine, endLine, limit) {
    return this.db.prepare(
      `SELECT callee_name AS calleeName, MIN(line) AS line
         FROM call_edges
         WHERE repo_id = ? AND rel_path = ? AND line >= ? AND line <= ?
         GROUP BY callee_name
         ORDER BY line
         LIMIT ?`
    ).all(repoId, relPath, startLine, endLine, limit);
  }
  /** Whether any symbols rows exist for the given repos (else pre-upgrade). */
  hasStructuralData(repoIds) {
    if (repoIds && repoIds.length) {
      const row = this.db.prepare(`SELECT 1 FROM symbols WHERE repo_id IN (${repoIds.map(() => "?").join(",")}) LIMIT 1`).get(...repoIds);
      return Boolean(row);
    }
    return Boolean(this.db.prepare("SELECT 1 FROM symbols LIMIT 1").get());
  }
  rowToStoredSymbol(row) {
    return {
      id: row.id,
      repoId: row.repo_id,
      repoName: row.repo_name,
      relPath: row.rel_path,
      absPath: path2.join(row.repo_path, row.rel_path),
      name: row.name,
      namePath: row.name_path,
      kind: row.kind,
      language: row.language,
      startLine: row.start_line,
      endLine: row.end_line,
      signature: row.signature ?? void 0
    };
  }
  // ---- retrieval ----------------------------------------------------------
  /**
   * K nearest dense neighbors, optionally restricted to a set of repos. Accepts
   * either a number[] query vector or an already-serialized float32 blob (the
   * dupes scan feeds stored blobs back without a decode/re-encode round trip).
   */
  denseSearch(queryVec, k, repoIds) {
    if (!this.vectorReady) return [];
    const blob = Buffer.isBuffer(queryVec) ? queryVec : vecToBlob(queryVec);
    if (!repoIds || repoIds.length === 0) {
      const rows = this.db.prepare(
        `SELECT chunk_id AS chunkId, distance FROM vec_chunks
           WHERE embedding MATCH ? ORDER BY distance LIMIT ?`
      ).all(blob, k);
      return rows;
    }
    const stmt = this.db.prepare(
      `SELECT chunk_id AS chunkId, distance FROM vec_chunks
       WHERE embedding MATCH ? AND repo_id = ? ORDER BY distance LIMIT ?`
    );
    const merged = [];
    for (const rid of repoIds) merged.push(...stmt.all(blob, BigInt(rid), k));
    merged.sort((a, b) => a.distance - b.distance);
    return merged.slice(0, k);
  }
  /** BM25 sparse search over content + symbol, optionally repo-restricted. */
  bm25Search(query, k, repoIds) {
    const match = toFtsQuery(query);
    if (!match) return [];
    try {
      if (!repoIds || repoIds.length === 0) {
        return this.db.prepare(
          `SELECT rowid AS chunkId, bm25(fts_chunks) AS score
             FROM fts_chunks WHERE fts_chunks MATCH ?
             ORDER BY score LIMIT ?`
        ).all(match, k);
      }
      const placeholders = repoIds.map(() => "?").join(",");
      return this.db.prepare(
        `SELECT f.rowid AS chunkId, bm25(fts_chunks) AS score
           FROM fts_chunks f JOIN chunks c ON c.id = f.rowid
           WHERE fts_chunks MATCH ? AND c.repo_id IN (${placeholders})
           ORDER BY score LIMIT ?`
      ).all(match, ...repoIds, k);
    } catch {
      return [];
    }
  }
  /**
   * Stream every embedded chunk (id, repo, relPath, embedding blob) in scope.
   * Backs the dupes batch scan; an iterator, not an array, so a large index
   * never materializes all blobs at once.
   */
  *iterateEmbedded(repoIds) {
    if (!this.vectorReady) return;
    const filter = repoIds && repoIds.length ? ` WHERE c.repo_id IN (${repoIds.map(() => "?").join(",")})` : "";
    const stmt = this.db.prepare(
      `SELECT v.chunk_id AS chunkId, c.repo_id AS repoId, c.rel_path AS relPath, c.symbol AS symbol, v.embedding AS embedding
       FROM vec_chunks v JOIN chunks c ON c.id = v.chunk_id${filter}`
    );
    for (const row of stmt.iterate(...repoIds && repoIds.length ? repoIds : [])) {
      yield { chunkId: row.chunkId, repoId: row.repoId, relPath: row.relPath, symbol: row.symbol ?? void 0, embedding: row.embedding };
    }
  }
  getChunks(ids) {
    const out = /* @__PURE__ */ new Map();
    if (ids.length === 0) return out;
    const placeholders = ids.map(() => "?").join(",");
    const rows = this.db.prepare(
      `SELECT c.*, r.name AS repo_name, r.path AS repo_path FROM chunks c
         JOIN repos r ON r.id = c.repo_id
         WHERE c.id IN (${placeholders})`
    ).all(...ids);
    for (const row of rows) {
      out.set(row.id, this.rowToStoredChunk(row));
    }
    return out;
  }
  /** List all chunks for a single file, ordered by start line. */
  getFileChunks(repoId, relPath) {
    const rows = this.db.prepare(
      `SELECT c.*, r.name AS repo_name, r.path AS repo_path FROM chunks c
         JOIN repos r ON r.id = c.repo_id
         WHERE c.repo_id = ? AND c.rel_path = ?
         ORDER BY c.start_line`
    ).all(repoId, relPath);
    return rows.map((row) => this.rowToStoredChunk(row));
  }
  rowToStoredChunk(row) {
    return {
      id: row.id,
      repoId: row.repo_id,
      repoName: row.repo_name,
      relPath: row.rel_path,
      absPath: path2.join(row.repo_path, row.rel_path),
      language: row.language,
      startLine: row.start_line,
      endLine: row.end_line,
      symbol: row.symbol ?? void 0,
      kind: row.kind,
      content: row.content
    };
  }
  stats() {
    const count = (t) => this.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
    return {
      repos: count("repos"),
      files: count("files"),
      chunks: count("chunks"),
      symbols: count("symbols"),
      pending: this.pendingCount(),
      model: this.getMeta("embedding_model"),
      dims: this.dims || void 0,
      cache: this.cacheStats()
    };
  }
  /** Per-repo inventory: file count, chunk count, and last-indexed timestamp. */
  repoStats() {
    const fileAgg = /* @__PURE__ */ new Map();
    for (const r of this.db.prepare("SELECT repo_id, COUNT(*) AS n, MAX(indexed_at) AS last FROM files GROUP BY repo_id").all()) {
      fileAgg.set(r.repo_id, { files: r.n, last: r.last });
    }
    const chunkAgg = /* @__PURE__ */ new Map();
    for (const r of this.db.prepare("SELECT repo_id, COUNT(*) AS n FROM chunks GROUP BY repo_id").all()) {
      chunkAgg.set(r.repo_id, r.n);
    }
    return this.listRepos().map((repo) => ({
      id: repo.id,
      name: repo.name,
      path: repo.path,
      files: fileAgg.get(repo.id)?.files ?? 0,
      chunks: chunkAgg.get(repo.id) ?? 0,
      lastIndexedAt: fileAgg.get(repo.id)?.last ?? null
    }));
  }
  vacuum() {
    this.db.exec("VACUUM");
  }
  close() {
    this.db.close();
  }
};
function* chunked(arr, size) {
  for (let i = 0; i < arr.length; i += size) yield arr.slice(i, i + size);
}
function parseJsonArray(raw) {
  if (typeof raw !== "string" || raw.length === 0) return void 0;
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) && v.length ? v : void 0;
  } catch {
    return void 0;
  }
}
function toFtsQuery(query) {
  const terms = query.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter((t) => t.length > 1);
  if (terms.length === 0) return null;
  return terms.map((t) => `"${t}"*`).join(" OR ");
}

// src/embedding/mlx.ts
import { spawn } from "node:child_process";
import { fileURLToPath as fileURLToPath2 } from "node:url";
import { createInterface } from "node:readline";

// src/embedding/pyenv.ts
import { spawnSync as spawnSync2 } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs3 from "node:fs";
import path3 from "node:path";
function lockfilePath() {
  let dir = path3.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const candidate = path3.join(dir, "requirements.lock");
    if (fs3.existsSync(candidate)) return candidate;
    const parent = path3.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(
    `codeseekr: bundled requirements.lock not found near ${fileURLToPath(import.meta.url)}. Reinstall the package \u2014 the pinned MLX runtime lockfile is missing.`
  );
}
var TARGET_PYTHON = [3, 12];
var MIN_PYTHON = [3, 10];
var PYTHON_CANDIDATES = ["python3.12"];
function pythonVersion(python) {
  const r = run(python, ["-c", "import sys; print(sys.version_info[0], sys.version_info[1])"]);
  if (r.status !== 0) return null;
  const parts = (r.stdout ?? "").trim().split(/\s+/).map(Number);
  if (parts.length < 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) return null;
  return [parts[0], parts[1]];
}
function meetsMin(v) {
  return v[0] > MIN_PYTHON[0] || v[0] === MIN_PYTHON[0] && v[1] >= MIN_PYTHON[1];
}
function resolvePython(preferred) {
  const tried = [];
  for (const cand of [preferred, ...PYTHON_CANDIDATES]) {
    const v = pythonVersion(cand);
    if (!v) continue;
    tried.push(`${cand} (${v[0]}.${v[1]})`);
    if (meetsMin(v)) return { python: cand, version: v };
  }
  return {
    error: `codeseekr pins its embedding runtime to Python ${TARGET_PYTHON[0]}.${TARGET_PYTHON[1]}, but no python${TARGET_PYTHON[0]}.${TARGET_PYTHON[1]} was found.
` + (tried.length ? `  Interpreters detected: ${tried.join(", ")}
` : "") + `  The bundled requirements.lock is the exact macOS-arm64 / CPython ${TARGET_PYTHON[0]}.${TARGET_PYTHON[1]} wheel closure, so the managed venv must be built with that interpreter.
  Fix: \`brew install python@${TARGET_PYTHON[0]}.${TARGET_PYTHON[1]}\`, or point CODESEEKR_PYTHON at a Python ${MIN_PYTHON[0]}.${MIN_PYTHON[1]}+ interpreter to override.`
  };
}
function ensurePythonEnv(opts) {
  const log = opts.log ?? ((m) => process.stderr.write(m + "\n"));
  const ready = findReadyPython(opts);
  if (ready) return ready;
  const venvDir = path3.join(opts.dataDir, "pyenv");
  const venvPython = path3.join(venvDir, "bin", "python");
  if (!opts.autoSetup) return opts.python;
  if (!fs3.existsSync(venvPython)) {
    const resolved = resolvePython(opts.python);
    if (resolved.error) throw new Error(resolved.error);
    const [maj, min] = resolved.version;
    log(`codeseekr: provisioning a Python ${maj}.${min} env for MLX embeddings at ${venvDir} \u2026`);
    fs3.mkdirSync(opts.dataDir, { recursive: true });
    const venv = run(resolved.python, ["-m", "venv", venvDir], 12e4);
    if (venv.status !== 0) {
      throw new Error(
        `Could not create a Python venv with "${resolved.python}". Install Python 3, or point CODESEEKR_PYTHON at one that has mlx-embeddings.
${venv.stderr ?? ""}`
      );
    }
  }
  run(venvPython, ["-m", "pip", "install", "-q", "--upgrade", "pip"], 3e5);
  const lock = lockfilePath();
  log(`codeseekr: installing the pinned MLX runtime from ${path3.basename(lock)} (first run only \u2014 this can take a few minutes) \u2026`);
  const pip = run(venvPython, ["-m", "pip", "install", "-q", "--no-deps", "-r", lock], 9e5);
  if (pip.signal === "SIGTERM") {
    throw new Error(
      `pip install timed out in ${venvDir} (likely dependency-resolution backtracking). Ensure the venv uses Python ${MIN_PYTHON[0]}.${MIN_PYTHON[1]}+.`
    );
  }
  if (pip.status !== 0) {
    throw new Error(`pip install failed in ${venvDir}:
${pip.stderr ?? ""}`);
  }
  if (!canImport(venvPython)) {
    throw new Error(`Installed packages but still cannot import mlx_embeddings from ${venvPython}.`);
  }
  log("codeseekr: Python env ready.");
  return venvPython;
}
function findReadyPython(opts) {
  if (canImport(opts.python)) return opts.python;
  const venvPython = path3.join(opts.dataDir, "pyenv", "bin", "python");
  if (canImport(venvPython)) return venvPython;
  return null;
}
function canImport(python) {
  return run(python, ["-c", "import mlx_embeddings"]).status === 0;
}
function run(cmd, args, timeoutMs) {
  return spawnSync2(cmd, args, { encoding: "utf8", timeout: timeoutMs });
}

// src/embedding/mlx.ts
var WORKER = fileURLToPath2(new URL("./mlx_embed.py", import.meta.url));
var EMBED_BATCH_TIMEOUT_MS = 3e4;
var MlxEmbedder = class {
  name = "mlx";
  model;
  opts;
  proc;
  rl;
  ready;
  dim;
  nextId = 0;
  pending = /* @__PURE__ */ new Map();
  stderr = "";
  constructor(opts) {
    this.opts = opts;
    this.model = opts.model;
  }
  async dimensions() {
    return this.start();
  }
  async embed(texts) {
    if (texts.length === 0) return [];
    await this.start();
    const out = [];
    const { batchSize } = this.opts;
    for (let i = 0; i < texts.length; i += batchSize) {
      out.push(...await this.embedBatch(texts.slice(i, i + batchSize)));
    }
    return out;
  }
  /**
   * Embed one batch with a hard timeout. On timeout the worker is killed and
   * restarted, then the batch is retried once. This prevents a hung Python
   * process from stalling an entire index run indefinitely.
   */
  async embedBatch(batch) {
    const timeout = new Promise((_, reject) => {
      const t = setTimeout(
        () => reject(new Error(`MLX embed timed out after ${EMBED_BATCH_TIMEOUT_MS}ms`)),
        EMBED_BATCH_TIMEOUT_MS
      );
      t.unref();
    });
    const req = this.request(batch);
    req.catch(() => {
    });
    try {
      return await Promise.race([req, timeout]);
    } catch (err) {
      if (!err.message.includes("timed out")) throw err;
      await this.restartWorker();
      return this.request(batch);
    }
  }
  /** Resolve a Python runtime, spawn the worker (once), and report its dim. */
  start() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      let python;
      try {
        python = ensurePythonEnv({
          python: this.opts.python,
          dataDir: this.opts.dataDir,
          autoSetup: this.opts.autoSetup
        });
      } catch (err) {
        reject(err);
        return;
      }
      let proc;
      try {
        proc = spawn(python, [WORKER, this.model], {
          stdio: ["pipe", "pipe", "pipe"]
        });
      } catch (err) {
        reject(new Error(`Failed to launch MLX worker via "${python}": ${err.message}`));
        return;
      }
      this.proc = proc;
      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", (d) => {
        this.stderr = (this.stderr + d).slice(-4e3);
      });
      proc.on("error", (err) => {
        reject(new Error(`Could not start "${python}". Is Python installed? ${err.message}`));
        this.failAll(err);
      });
      proc.on("exit", (code) => {
        const err = new Error(
          `MLX worker exited (code ${code}). Ensure mlx-embeddings is installed (pip install mlx-embeddings) on Apple Silicon.${this.stderr ? `
${this.stderr.trim()}` : ""}`
        );
        reject(err);
        this.failAll(err);
      });
      this.rl = createInterface({ input: proc.stdout });
      this.rl.on("line", (line) => this.onLine(line, resolve, reject));
    });
    return this.ready;
  }
  /** Handle one line from the worker: the ready/fatal handshake or a response. */
  onLine(line, ready, fail2) {
    line = line.trim();
    if (!line) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.type === "fatal") {
      fail2(new Error(msg.error ?? "MLX worker failed to start"));
      return;
    }
    if (msg.type === "ready") {
      this.dim = msg.dim ?? 0;
      ready(this.dim);
      return;
    }
    if (typeof msg.id === "number") {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`MLX embed failed: ${msg.error}`));
      else p.resolve(msg.embeddings ?? []);
    }
  }
  /** Send one batch and await its embeddings. */
  request(batch) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      const payload = JSON.stringify({ id, texts: batch, max_length: this.opts.maxLength });
      this.proc.stdin.write(payload + "\n", (err) => {
        if (err) {
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }
  /** Kill the hung worker and spawn a fresh one, ready to accept requests. */
  async restartWorker() {
    this.rl?.close();
    this.proc?.kill();
    this.failAll(new Error("MLX worker restarting after timeout"));
    this.proc = void 0;
    this.rl = void 0;
    this.ready = void 0;
    this.stderr = "";
    await this.start();
  }
  failAll(err) {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }
  /** Stop the worker. Safe to call multiple times. */
  close() {
    this.rl?.close();
    this.proc?.stdin.end();
    this.proc?.kill();
  }
};

// src/embedding/warmClient.ts
import net from "node:net";
import { spawn as spawn2 } from "node:child_process";
import { fileURLToPath as fileURLToPath3 } from "node:url";
import { createInterface as createInterface2 } from "node:readline";

// src/embedding/warmSocket.ts
import path4 from "node:path";
import crypto from "node:crypto";
function socketPathFor(dataDir, model) {
  const hash = crypto.createHash("sha256").update(model).digest("hex").slice(0, 8);
  return path4.join(dataDir, `embed-${hash}.sock`);
}

// src/embedding/warmClient.ts
var SERVER = fileURLToPath3(new URL("./warmServer.js", import.meta.url));
var HANDSHAKE_TIMEOUT_MS = 5e3;
var WARM_BATCH_TIMEOUT_MS = 3e4;
var WarmEmbedder = class {
  name = "mlx-warm";
  model;
  opts;
  socket;
  conn;
  rl;
  ready;
  dim = 0;
  nextId = 0;
  pending = /* @__PURE__ */ new Map();
  fallback;
  constructor(opts) {
    this.opts = opts;
    this.model = opts.model;
    this.socket = socketPathFor(opts.dataDir, opts.model);
  }
  dimensions() {
    return this.start();
  }
  async embed(texts) {
    if (texts.length === 0) return [];
    await this.start();
    if (this.fallback) return this.fallback.embed(texts);
    const out = [];
    const { batchSize } = this.opts;
    for (let i = 0; i < texts.length; i += batchSize) {
      out.push(...await this.requestWithRetry(texts.slice(i, i + batchSize)));
    }
    return out;
  }
  /**
   * Send one batch, transparently reconnecting if the daemon dropped the socket
   * mid-index (e.g. it idle-timed-out or crashed between batches). A hard
   * per-batch timeout ensures a hung daemon (Python worker stuck from a previous
   * interrupted run) can't stall the whole index indefinitely.
   */
  async requestWithRetry(batch, attempt = 0) {
    try {
      if (!this.conn && !this.fallback) await this.start();
      if (this.fallback) return await this.fallback.embed(batch);
      const req = this.request(batch);
      req.catch(() => {
      });
      const timeout = new Promise((_, reject) => {
        const t = setTimeout(
          () => reject(new Error(`warm embed timed out after ${WARM_BATCH_TIMEOUT_MS}ms`)),
          WARM_BATCH_TIMEOUT_MS
        );
        t.unref();
      });
      return await Promise.race([req, timeout]);
    } catch (err) {
      if (attempt >= 2) throw err;
      this.conn?.destroy();
      this.ready = void 0;
      await delay(250 * (attempt + 1));
      return this.requestWithRetry(batch, attempt + 1);
    }
  }
  start() {
    if (this.ready) return this.ready;
    this.ready = this.connectOrSpawn().catch(() => {
      this.fallback = new MlxEmbedder(this.opts);
      return this.fallback.dimensions();
    });
    return this.ready;
  }
  async connectOrSpawn() {
    try {
      return await this.connect();
    } catch {
    }
    this.spawnDaemon();
    const deadline = Date.now() + 45e3;
    let lastErr;
    while (Date.now() < deadline) {
      await delay(300);
      try {
        return await this.connect();
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error("warm embedding daemon did not start");
  }
  /** Open the socket and complete the ready/fatal handshake. */
  connect() {
    return new Promise((resolve, reject) => {
      let handshook = false;
      let settled = false;
      const finish = (fn) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      const timer = setTimeout(
        () => finish(() => {
          c2.destroy();
          reject(new Error("handshake timeout"));
        }),
        HANDSHAKE_TIMEOUT_MS
      );
      const c2 = net.connect(this.socket);
      c2.setEncoding("utf8");
      const onConnectError = (e) => {
        if (handshook) return;
        finish(() => {
          c2.destroy();
          reject(e);
        });
      };
      c2.once("error", onConnectError);
      c2.once("close", () => {
        if (!handshook) finish(() => reject(new Error("connection closed before handshake")));
      });
      c2.once("connect", () => {
        const rl = createInterface2({ input: c2 });
        rl.on("error", () => {
        });
        rl.on("line", (line) => {
          line = line.trim();
          if (!line) return;
          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            return;
          }
          if (!handshook) {
            if (msg.type === "fatal") {
              finish(() => {
                c2.destroy();
                reject(new Error(msg.error ?? "daemon fatal"));
              });
              return;
            }
            if (msg.type !== "ready") return;
            if (msg.model && msg.model !== this.model) {
              finish(() => {
                c2.destroy();
                reject(new Error(`daemon serves ${msg.model}, wanted ${this.model}`));
              });
              return;
            }
            handshook = true;
            this.conn = c2;
            this.rl = rl;
            this.dim = msg.dim ?? 0;
            c2.removeListener("error", onConnectError);
            c2.on("error", (e) => this.onClose(e));
            c2.on("close", () => this.onClose(new Error("warm embedding connection closed")));
            finish(() => resolve(this.dim));
            return;
          }
          this.onResponse(msg);
        });
      });
    });
  }
  onResponse(msg) {
    if (typeof msg.id !== "number") return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (msg.error) p.reject(new Error(`warm embed failed: ${msg.error}`));
    else p.resolve(msg.embeddings ?? []);
  }
  request(batch) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      const payload = JSON.stringify({ id, texts: batch, max_length: this.opts.maxLength });
      this.conn.write(payload + "\n", (err) => {
        if (err) {
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }
  spawnDaemon() {
    const child = spawn2(
      process.execPath,
      [
        SERVER,
        "--socket",
        this.socket,
        "--model",
        this.model,
        "--python",
        this.opts.python,
        "--data-dir",
        this.opts.dataDir,
        "--auto-setup",
        String(this.opts.autoSetup),
        "--batch-size",
        String(this.opts.batchSize),
        "--max-length",
        String(this.opts.maxLength),
        "--idle-ms",
        String(this.opts.idleTimeoutMs)
      ],
      { detached: true, stdio: "ignore" }
    );
    child.unref();
  }
  /** Connection dropped (daemon TTL'd out or errored): reset so the next call reconnects. */
  onClose(err) {
    this.conn = void 0;
    this.rl = void 0;
    this.ready = void 0;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }
  close() {
    this.rl?.close();
    this.conn?.destroy();
    this.conn = void 0;
    this.fallback?.close();
  }
};
function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// src/embedding/index.ts
function createEmbedder(cfg) {
  const { embedding: e } = cfg;
  const base = {
    model: e.model,
    python: e.python,
    batchSize: e.batchSize,
    maxLength: e.maxLength,
    dataDir: cfg.dataDir,
    autoSetup: e.autoSetup
  };
  return e.warmServer ? new WarmEmbedder({ ...base, idleTimeoutMs: e.idleTimeoutMs }) : new MlxEmbedder(base);
}

// src/indexer/indexer.ts
import fs5 from "node:fs";
import crypto2 from "node:crypto";
import path7 from "node:path";

// src/chunking/chunker.ts
import path5 from "node:path";
import v8 from "node:v8";
import { createRequire } from "node:module";
import Parser from "web-tree-sitter";

// src/chunking/languages.ts
var KOTLIN_EDGE_STOPLIST = /* @__PURE__ */ new Set([
  "apply",
  "let",
  "run",
  "also",
  "with",
  "takeIf",
  "takeUnless",
  "use",
  "lazy",
  "repeat",
  "runCatching",
  "synchronized"
]);
var SWIFT_EDGE_STOPLIST = /* @__PURE__ */ new Set([
  "withExtendedLifetime",
  "autoreleasepool"
]);
var JS_TS_DEFS = /* @__PURE__ */ new Set([
  "function_declaration",
  "generator_function_declaration",
  "function_expression",
  "arrow_function",
  "method_definition",
  "class_declaration",
  "abstract_class_declaration",
  "interface_declaration",
  "type_alias_declaration",
  "enum_declaration",
  "module"
  // namespace X {}
]);
var JS_TS_CALLS = /* @__PURE__ */ new Set(["call_expression", "new_expression"]);
var SPECS = {
  typescript: { name: "typescript", grammar: "tree-sitter-typescript", defTypes: JS_TS_DEFS, callTypes: JS_TS_CALLS },
  tsx: { name: "tsx", grammar: "tree-sitter-tsx", defTypes: JS_TS_DEFS, callTypes: JS_TS_CALLS },
  javascript: { name: "javascript", grammar: "tree-sitter-javascript", defTypes: JS_TS_DEFS, callTypes: JS_TS_CALLS },
  python: {
    name: "python",
    grammar: "tree-sitter-python",
    defTypes: /* @__PURE__ */ new Set(["function_definition", "class_definition", "decorated_definition"]),
    callTypes: /* @__PURE__ */ new Set(["call"])
  },
  go: {
    name: "go",
    grammar: "tree-sitter-go",
    defTypes: /* @__PURE__ */ new Set([
      "function_declaration",
      "method_declaration",
      "type_declaration"
    ]),
    callTypes: /* @__PURE__ */ new Set(["call_expression"])
  },
  rust: {
    name: "rust",
    grammar: "tree-sitter-rust",
    defTypes: /* @__PURE__ */ new Set([
      "function_item",
      "impl_item",
      "struct_item",
      "enum_item",
      "trait_item",
      "mod_item",
      "macro_definition"
    ]),
    callTypes: /* @__PURE__ */ new Set(["call_expression", "macro_invocation"])
  },
  java: {
    name: "java",
    grammar: "tree-sitter-java",
    defTypes: /* @__PURE__ */ new Set([
      "class_declaration",
      "interface_declaration",
      "enum_declaration",
      "record_declaration",
      "method_declaration",
      "constructor_declaration"
    ]),
    callTypes: /* @__PURE__ */ new Set(["method_invocation", "object_creation_expression"])
  },
  kotlin: {
    name: "kotlin",
    grammar: "tree-sitter-kotlin",
    defTypes: /* @__PURE__ */ new Set(["class_declaration", "function_declaration", "object_declaration"]),
    callTypes: /* @__PURE__ */ new Set(["call_expression"]),
    edgeStoplist: KOTLIN_EDGE_STOPLIST
  },
  ruby: {
    name: "ruby",
    grammar: "tree-sitter-ruby",
    defTypes: /* @__PURE__ */ new Set(["method", "class", "module", "singleton_method"]),
    callTypes: /* @__PURE__ */ new Set(["call"])
  },
  c: {
    name: "c",
    grammar: "tree-sitter-c",
    defTypes: /* @__PURE__ */ new Set(["function_definition", "struct_specifier", "enum_specifier"]),
    callTypes: /* @__PURE__ */ new Set(["call_expression"])
  },
  cpp: {
    name: "cpp",
    grammar: "tree-sitter-cpp",
    defTypes: /* @__PURE__ */ new Set([
      "function_definition",
      "class_specifier",
      "struct_specifier",
      "enum_specifier",
      "namespace_definition"
    ]),
    callTypes: /* @__PURE__ */ new Set(["call_expression"])
  },
  csharp: {
    name: "csharp",
    grammar: "tree-sitter-c_sharp",
    defTypes: /* @__PURE__ */ new Set([
      "class_declaration",
      "interface_declaration",
      "struct_declaration",
      "enum_declaration",
      "method_declaration",
      "constructor_declaration",
      "record_declaration"
    ]),
    callTypes: /* @__PURE__ */ new Set(["invocation_expression", "object_creation_expression"])
  },
  php: {
    name: "php",
    grammar: "tree-sitter-php",
    defTypes: /* @__PURE__ */ new Set([
      "function_definition",
      "method_declaration",
      "class_declaration",
      "interface_declaration",
      "trait_declaration"
    ]),
    // The php grammar has no method_call_expression; member/scoped calls are
    // separate node types.
    callTypes: /* @__PURE__ */ new Set([
      "function_call_expression",
      "member_call_expression",
      "scoped_call_expression",
      "object_creation_expression"
    ])
  },
  scala: {
    name: "scala",
    grammar: "tree-sitter-scala",
    defTypes: /* @__PURE__ */ new Set([
      "function_definition",
      "class_definition",
      "object_definition",
      "trait_definition"
    ]),
    callTypes: /* @__PURE__ */ new Set(["call_expression"])
  },
  swift: {
    name: "swift",
    grammar: "tree-sitter-swift",
    defTypes: /* @__PURE__ */ new Set([
      "function_declaration",
      "class_declaration",
      "protocol_declaration",
      "property_declaration"
    ]),
    callTypes: /* @__PURE__ */ new Set(["call_expression"]),
    edgeStoplist: SWIFT_EDGE_STOPLIST
  }
};
var EXT_TO_LANG = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".py": "python",
  ".pyi": "python",
  ".go": "go",
  ".rs": "rust",
  ".java": "java",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".rb": "ruby",
  ".c": "c",
  ".h": "c",
  ".cpp": "cpp",
  ".cc": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".hh": "cpp",
  ".cs": "csharp",
  ".php": "php",
  ".scala": "scala",
  ".sc": "scala",
  ".swift": "swift"
};
var PLAINTEXT_EXTS = /* @__PURE__ */ new Set([
  ".md",
  ".markdown",
  ".txt",
  ".rst",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".sql",
  ".sh",
  ".bash",
  ".html",
  ".css",
  ".scss"
]);
function specForExt(ext) {
  const lang = EXT_TO_LANG[ext.toLowerCase()];
  return lang ? SPECS[lang] : void 0;
}
function plaintextLang(ext) {
  const e = ext.toLowerCase();
  if (PLAINTEXT_EXTS.has(e)) return e.replace(/^\./, "") || "text";
  return void 0;
}
function isIndexableExt(ext) {
  return Boolean(specForExt(ext) || plaintextLang(ext));
}

// src/chunking/chunker.ts
var require2 = createRequire(import.meta.url);
var ParserPool = class {
  initialized = false;
  cache = /* @__PURE__ */ new Map();
  async init() {
    if (this.initialized) return;
    v8.setFlagsFromString("--liftoff-only");
    const wasmPath = require2.resolve("web-tree-sitter/tree-sitter.wasm");
    await Parser.init({
      locateFile: (name) => name.endsWith(".wasm") ? wasmPath : name
    });
    this.initialized = true;
  }
  /** Resolve and cache a grammar, returning null if it can't be loaded. */
  async language(grammar) {
    await this.init();
    if (this.cache.has(grammar)) return this.cache.get(grammar);
    let lang = null;
    try {
      const wasm = require2.resolve(`tree-sitter-wasms/out/${grammar}.wasm`);
      lang = await Parser.Language.load(wasm);
    } catch {
      lang = null;
    }
    this.cache.set(grammar, lang);
    return lang;
  }
};
var pool = new ParserPool();
var PARSE_TIMEOUT_MICROS = 5e6;
var SIGNATURE_MAX = 200;
var EMPTY_STRUCTURE = { symbols: [], callEdges: [] };
var TRANSPARENT_WRAPPERS = /* @__PURE__ */ new Set(["decorated_definition"]);
async function chunkFile(absPath, relPath, source, opts) {
  const ext = path5.extname(absPath);
  const spec = specForExt(ext);
  if (spec) {
    const lang = await pool.language(spec.grammar);
    if (lang) {
      try {
        return astChunks(source, relPath, absPath, spec, lang, opts);
      } catch {
      }
    }
  }
  const langTag = spec?.name ?? plaintextLang(ext) ?? "text";
  return {
    chunks: lineChunks(source, relPath, absPath, langTag, 0, countLines(source), opts),
    ...EMPTY_STRUCTURE
  };
}
function astChunks(source, relPath, absPath, spec, lang, opts) {
  const parser = new Parser();
  parser.setLanguage(lang);
  parser.setTimeoutMicros(PARSE_TIMEOUT_MICROS);
  const tree = parser.parse(source);
  if (!tree) {
    parser.delete();
    throw new Error(`tree-sitter parse timed out on ${relPath}`);
  }
  const chunks = [];
  const symbols = [];
  const callEdges = [];
  const covered = [];
  const visit = (node, namePath, chunkEmitted) => {
    for (const child of node.namedChildren) {
      if (spec.defTypes.has(child.type)) {
        const name = nodeName(child);
        const symbolPath = name ? [...namePath, name] : namePath;
        const wrapper = TRANSPARENT_WRAPPERS.has(child.type);
        const recursePath = wrapper ? namePath : symbolPath;
        if (name && !wrapper) {
          symbols.push({
            relPath,
            name,
            namePath: symbolPath.join("."),
            kind: child.type,
            language: spec.name,
            startLine: child.startPosition.row + 1,
            endLine: child.endPosition.row + 1,
            signature: signatureOf(child)
          });
        }
        const len = child.endIndex - child.startIndex;
        if (!chunkEmitted && len <= opts.maxChars) {
          pushChunk(
            chunks,
            {
              relPath,
              absPath,
              language: spec.name,
              startLine: child.startPosition.row + 1,
              endLine: child.endPosition.row + 1,
              symbol: symbolPath.join(".") || void 0,
              kind: child.type,
              content: child.text
            },
            opts
          );
          covered.push([child.startPosition.row, child.endPosition.row]);
          visit(child, recursePath, true);
        } else {
          visit(child, recursePath, chunkEmitted);
        }
      } else {
        if (spec.callTypes.has(child.type)) {
          const callee = calleeLeaf(child);
          if (callee && callee.length >= 2 && !spec.edgeStoplist?.has(callee)) {
            callEdges.push({
              relPath,
              calleeName: callee,
              callerNamePath: namePath.join(".") || void 0,
              line: child.startPosition.row + 1
            });
          }
        }
        visit(child, namePath, chunkEmitted);
      }
    }
  };
  visit(tree.rootNode, [], false);
  tree.delete();
  parser.delete();
  addGapChunks(source, relPath, absPath, spec.name, covered, opts, chunks);
  chunks.sort((a, b) => a.startLine - b.startLine);
  return { chunks, symbols, callEdges };
}
var IDENTIFIER_TYPES = /* @__PURE__ */ new Set(["simple_identifier", "type_identifier", "identifier"]);
function nodeName(node) {
  if (node.type === "decorated_definition") {
    const inner = node.childForFieldName("definition") ?? firstNamedChild(node, ["function_definition", "class_definition"]);
    if (inner) return nodeName(inner);
  }
  if (node.type === "type_declaration") {
    const spec = firstNamedChild(node, ["type_spec"]);
    if (spec) return nodeName(spec);
  }
  const direct = node.childForFieldName("name");
  if (direct) return direct.text;
  for (const field of ["declarator", "type", "pattern"]) {
    const n = node.childForFieldName(field);
    if (n) return n.text.split(/\s|\(/)[0];
  }
  for (const c2 of node.namedChildren) {
    if (IDENTIFIER_TYPES.has(c2.type)) return c2.text;
  }
  return void 0;
}
function firstNamedChild(node, types) {
  for (const c2 of node.namedChildren) if (types.includes(c2.type)) return c2;
  return void 0;
}
function calleeLeaf(callNode) {
  const callee = firstField(callNode, ["function", "name", "method", "constructor", "type", "macro"]);
  if (callee) return descendToLeaf(callee);
  const first = callNode.namedChildren[0];
  if (first) return rightmostIdentifier(first, 0) ?? descendToLeaf(callNode);
  return descendToLeaf(callNode);
}
function rightmostIdentifier(node, depth) {
  if (depth > 8) return void 0;
  if (IDENTIFIER_TYPES.has(node.type)) return leafText(node.text);
  if (node.type.endsWith("call_expression")) {
    const inner = node.namedChildren[0];
    return inner ? rightmostIdentifier(inner, depth + 1) : void 0;
  }
  for (let i = node.namedChildren.length - 1; i >= 0; i--) {
    const found = rightmostIdentifier(node.namedChildren[i], depth + 1);
    if (found) return found;
  }
  return void 0;
}
function descendToLeaf(node) {
  let cur = node;
  for (let i = 0; i < 32; i++) {
    const next = firstField(cur, ["property", "field", "attribute", "name", "method"]);
    if (!next || next.id === cur.id) break;
    cur = next;
  }
  return leafText(cur.text);
}
function firstField(node, fields) {
  for (const f of fields) {
    const n = node.childForFieldName(f);
    if (n) return n;
  }
  return null;
}
function leafText(text) {
  if (!text) return void 0;
  const segs = text.split(/[.:]/).filter(Boolean);
  const leaf = segs.length ? segs[segs.length - 1] : text;
  return /^[A-Za-z_$][\w$]*$/.test(leaf) ? leaf : void 0;
}
function signatureOf(node) {
  const body = node.childForFieldName("body");
  const end = body ? body.startIndex : node.endIndex;
  let sig = node.text.slice(0, Math.max(0, end - node.startIndex)).replace(/\s+/g, " ").trim();
  if (sig.length > SIGNATURE_MAX) sig = sig.slice(0, SIGNATURE_MAX);
  return sig || void 0;
}
function addGapChunks(source, relPath, absPath, language, covered, opts, out) {
  const lines = source.split("\n");
  const isCovered = new Array(lines.length).fill(false);
  for (const [s, e] of covered) {
    for (let i = s; i <= e && i < lines.length; i++) isCovered[i] = true;
  }
  let runStart = -1;
  const flush = (endExclusive) => {
    if (runStart < 0) return;
    const text = lines.slice(runStart, endExclusive).join("\n");
    if (text.trim().length >= opts.minChars) {
      for (const c2 of lineChunks(text, relPath, absPath, language, runStart, endExclusive, opts)) {
        out.push(c2);
      }
    }
    runStart = -1;
  };
  for (let i = 0; i < lines.length; i++) {
    const blank = lines[i].trim().length === 0;
    if (isCovered[i] || blank) {
      flush(i);
    } else if (runStart < 0) {
      runStart = i;
    }
  }
  flush(lines.length);
}
function lineChunks(text, relPath, absPath, language, baseRow, _endRow, opts) {
  const lines = text.split("\n");
  const chunks = [];
  let buf = [];
  let bufStart = 0;
  let bufChars = 0;
  const flush = (endIdx) => {
    if (buf.length === 0) return;
    const content = buf.join("\n");
    if (content.trim().length >= opts.minChars) {
      chunks.push({
        relPath,
        absPath,
        language,
        startLine: baseRow + bufStart + 1,
        endLine: baseRow + endIdx + 1,
        kind: "block",
        content
      });
    }
    buf = [];
    bufChars = 0;
  };
  for (let i = 0; i < lines.length; i++) {
    if (buf.length === 0) bufStart = i;
    buf.push(lines[i]);
    bufChars += lines[i].length + 1;
    if (bufChars >= opts.maxChars) flush(i);
  }
  flush(lines.length - 1);
  return chunks;
}
function pushChunk(out, chunk, opts) {
  if (chunk.content.trim().length >= opts.minChars) out.push(chunk);
}
function countLines(s) {
  let n = 1;
  for (let i = 0; i < s.length; i++) if (s[i] === "\n") n++;
  return n;
}

// src/indexer/walk.ts
import fs4 from "node:fs";
import path6 from "node:path";
import { createRequire as createRequire2 } from "node:module";
var ignore = createRequire2(import.meta.url)("ignore");
var ALWAYS_SKIP = /* @__PURE__ */ new Set([
  ".git",
  "node_modules",
  ".codeseekr",
  "dist",
  "build",
  "out",
  "target",
  ".next",
  ".nuxt",
  ".venv",
  "venv",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  "vendor",
  ".gradle",
  ".idea",
  ".vscode",
  "coverage"
]);
var SKIP_FILES = /* @__PURE__ */ new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "npm-shrinkwrap.json",
  "composer.lock",
  "Cargo.lock",
  "poetry.lock",
  "Gemfile.lock",
  "go.sum"
]);
var MAX_FILE_BYTES = 1e6;
function walkRepo(root, opts = {}) {
  const useGitignore = !opts.ignoreGitignore;
  const ig = ignore();
  const results = [];
  if (useGitignore) {
    loadGitignoreInto(ig, root, "");
  }
  const ex = opts.excludes && opts.excludes.length ? ignore().add(opts.excludes) : null;
  const excluded = (rel, isDir) => ex !== null && (ex.ignores(rel) || isDir && ex.ignores(`${rel}/`));
  const recurse = (dir) => {
    let entries;
    try {
      entries = fs4.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path6.join(dir, entry.name);
      const rel = toPosix(path6.relative(root, abs));
      if (entry.isDirectory()) {
        if (ALWAYS_SKIP.has(entry.name)) continue;
        if (excluded(rel, true)) continue;
        if (ig.ignores(`${rel}/`)) continue;
        if (useGitignore) loadGitignoreInto(ig, abs, rel);
        recurse(abs);
      } else if (entry.isFile()) {
        if (SKIP_FILES.has(entry.name)) continue;
        const ext = path6.extname(entry.name).toLowerCase();
        if (!isIndexableExt(ext)) continue;
        if (opts.skipExts?.has(ext)) continue;
        if (excluded(rel, false)) continue;
        if (ig.ignores(rel)) continue;
        let st;
        try {
          st = fs4.statSync(abs);
        } catch {
          continue;
        }
        if (st.size > MAX_FILE_BYTES || st.size === 0) continue;
        results.push({ absPath: abs, relPath: rel, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  };
  recurse(root);
  return results;
}
function loadGitignoreInto(ig, dir, relDir) {
  const file = path6.join(dir, ".gitignore");
  if (!fs4.existsSync(file)) return;
  try {
    const content = fs4.readFileSync(file, "utf8");
    if (!relDir) {
      ig.add(content);
      return;
    }
    for (const rawLine of content.split("\n")) {
      const line = rawLine.trimEnd();
      if (!line || line.startsWith("#")) continue;
      const negated = line.startsWith("!");
      const pattern = negated ? line.slice(1) : line;
      const prefixed = prefixPattern(relDir, pattern);
      ig.add(negated ? `!${prefixed}` : prefixed);
    }
  } catch {
  }
}
function prefixPattern(relDir, pattern) {
  if (pattern.startsWith("/")) {
    return `${relDir}${pattern}`;
  }
  const withoutTrailing = pattern.endsWith("/") ? pattern.slice(0, -1) : pattern;
  if (withoutTrailing.includes("/")) {
    return `${relDir}/${pattern}`;
  }
  return `${relDir}/**/${pattern}`;
}
function toPosix(p) {
  return p.split(path6.sep).join("/");
}

// src/search/pathClass.ts
var DOC_RE = /\.(md|mdx|markdown|txt|rst|adoc)$/i;
var TEST_RE = /(^|\/)(tests?|__tests__|spec)(\/|$)|\.(test|spec)\.[a-z]+$/i;
function pathClass(relPath) {
  if (DOC_RE.test(relPath)) return "doc";
  if (TEST_RE.test(relPath)) return "test";
  return "src";
}
function pathWeight(relPath, docPenalty, testPenalty) {
  switch (pathClass(relPath)) {
    case "doc":
      return docPenalty;
    case "test":
      return testPenalty;
    default:
      return 1;
  }
}
function classRank(relPath) {
  switch (pathClass(relPath)) {
    case "src":
      return 0;
    case "test":
      return 1;
    case "doc":
      return 2;
  }
}

// src/embedding/promptStyle.ts
function resolvePromptStyle(model, configured) {
  if (configured && configured !== "auto") return configured;
  const m = model.toLowerCase();
  if (/\be5\b/.test(m)) return "e5";
  if (m.includes("qwen")) return "qwen-instruct";
  if (m.includes("gemma")) return "gemma";
  return "plain";
}
function formatQueryText(query, style, instruction) {
  switch (style) {
    case "qwen-instruct": {
      const ins = instruction?.trim();
      return ins ? `Instruct: ${ins}
Query: ${query}` : query;
    }
    case "e5":
      return `query: ${query}`;
    case "gemma":
      return `task: search result | query: ${query}`;
    case "plain":
      return query;
  }
}
function formatDocText(text, style) {
  switch (style) {
    case "e5":
      return `passage: ${text}`;
    case "gemma":
      return `title: none | text: ${text}`;
    default:
      return text;
  }
}

// src/indexer/indexer.ts
var EMBED_WINDOW = 512;
var RACY_MTIME_MS = 2e3;
var Indexer = class {
  constructor(store, embedder, cfg) {
    this.store = store;
    this.embedder = embedder;
    this.cfg = cfg;
  }
  store;
  embedder;
  cfg;
  /** Index (or re-index) a repository rooted at `repoPath`. */
  async indexRepo(repoPath, name, onProgress, opts = {}) {
    const root = path7.resolve(repoPath);
    if (!fs5.existsSync(root) || !fs5.statSync(root).isDirectory()) {
      throw new Error(`Not a directory: ${root}`);
    }
    const repoName = name ?? path7.basename(root);
    const repo = this.store.upsertRepo(repoName, root);
    const skipExts = opts.skipExts ?? (repo.skipExts ? new Set(repo.skipExts) : void 0);
    const excludes = opts.excludes ?? repo.excludes;
    this.store.setRepoSettings(repo.id, {
      skipExts: skipExts ? [...skipExts] : void 0,
      excludes
    });
    repo.skipExts = skipExts ? [...skipExts] : void 0;
    repo.excludes = excludes;
    if (this.cfg.embedding.cache.enabled) this.seedCache();
    const files = walkRepo(root, { ignoreGitignore: opts.ignoreGitignore, skipExts, excludes });
    const known = this.store.getFileState(repo.id);
    const seen = /* @__PURE__ */ new Set();
    const candidates = [];
    for (const f of files) {
      seen.add(f.relPath);
      const mtime = Math.floor(f.mtimeMs);
      const prev = known.get(f.relPath);
      if (!opts.force && prev && (prev.structuralVersion ?? 0) >= STRUCTURAL_VERSION && statClean(prev, mtime, f.size)) {
        continue;
      }
      candidates.push({ absPath: f.absPath, relPath: f.relPath, mtime, size: f.size });
    }
    let deleted = 0;
    for (const relPath of known.keys()) {
      if (!seen.has(relPath)) {
        this.store.deleteFile(repo.id, relPath);
        deleted++;
      }
    }
    onProgress?.({
      phase: "scan",
      repo: repoName,
      filesDone: 0,
      filesTotal: candidates.length,
      chunks: 0
    });
    let filesChanged = 0;
    let totalChunks = 0;
    let totalSymbols = 0;
    let totalEdges = 0;
    let skipped = 0;
    for (let i = 0; i < candidates.length; i++) {
      const file = candidates[i];
      try {
        const buf = readBytes(file.absPath);
        if (buf === null) {
          skipped++;
        } else {
          const hash = sha256Buf(buf);
          const prev = known.get(file.relPath);
          if (!opts.force && prev && prev.hash === hash && (prev.structuralVersion ?? 0) >= STRUCTURAL_VERSION) {
            this.store.updateFileStat(repo.id, file.relPath, file.mtime, file.size);
          } else {
            const source = decodeText(buf);
            if (source === null) {
              skipped++;
            } else {
              const { chunks, symbols, callEdges } = await chunkFile(
                file.absPath,
                file.relPath,
                source,
                this.cfg.chunking
              );
              this.store.replaceFileChunks(repo.id, file.relPath, hash, file.mtime, chunks, {
                symbols,
                callEdges,
                size: file.size
              });
              filesChanged++;
              totalChunks += chunks.length;
              totalSymbols += symbols.length;
              totalEdges += callEdges.length;
            }
          }
        }
      } catch {
        skipped++;
      }
      onProgress?.({
        phase: "structure",
        repo: repoName,
        filesDone: i + 1,
        filesTotal: candidates.length,
        chunks: totalChunks,
        symbols: totalSymbols,
        currentFile: file.relPath
      });
    }
    let embedded = { embedded: 0, fromCache: 0, pending: this.store.pendingCount(repo.id) };
    if (opts.embed !== false && embedded.pending > 0) {
      embedded = await this.embedPending({ repoId: repo.id, repoName, noCache: opts.noCache, onProgress });
    }
    onProgress?.({
      phase: "done",
      repo: repoName,
      filesDone: candidates.length,
      filesTotal: candidates.length,
      chunks: totalChunks,
      symbols: totalSymbols
    });
    return {
      repo,
      filesScanned: files.length,
      filesChanged,
      filesDeleted: deleted,
      chunks: totalChunks,
      skipped,
      symbols: totalSymbols,
      callEdges: totalEdges,
      chunksEmbedded: embedded.embedded,
      chunksPending: embedded.pending,
      fromCache: embedded.fromCache
    };
  }
  /**
   * Phase 2: embed every pending chunk (optionally scoped to a repo), cache
   * first. Pending is drained in priority order (src before tests before
   * docs, then by path) so the highest-signal chunks become dense-searchable
   * first; resume keeps that order automatically since pending is recomputed
   * each run. Batches across files at cfg.embedding.batchSize. A failed batch
   * is retried once, then the drain aborts reporting the remaining pending
   * count — the next run recomputes pending and resumes. Public so
   * `codeseekr index` after a structural-only run, and the bench, can drive
   * it directly. `noCache` skips cache lookups (fresh embeds overwrite any
   * suspect entries) — the escape hatch for corrupt vectors.
   */
  async embedPending(opts = {}) {
    const { repoId, onProgress } = opts;
    const repoName = opts.repoName ?? "index";
    const model = this.embedder.model;
    const storedModel = this.store.getMeta("embedding_model");
    if (storedModel && storedModel !== model && this.store.hasVectors) {
      throw new Error(
        `Index was embedded with ${storedModel}, but the current model is ${model}. Vectors from different models are incompatible, so the index must be rebuilt: run \`codeseekr reset\` to erase it (the Python runtime and downloaded models are kept), then re-run \`codeseekr index\` for each project; or pass --model ${storedModel} to keep using the existing index.`
      );
    }
    const cacheCfg = this.cfg.embedding.cache;
    const lookupCache = cacheCfg.enabled && !opts.noCache;
    if (cacheCfg.enabled) this.seedCache();
    const refs = this.store.pendingChunkRefs(repoId);
    refs.sort((a, b) => classRank(a.relPath) - classRank(b.relPath) || (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
    const pendingIds = refs.map((r) => r.id);
    if (pendingIds.length === 0) return { embedded: 0, fromCache: 0, pending: 0 };
    const finish = (result) => {
      if (cacheCfg.enabled) {
        this.store.pruneEmbedCache({ maxAgeDays: cacheCfg.maxAgeDays, maxBytes: cacheCfg.maxBytes });
      }
      return result;
    };
    const knownDims = this.store.getMeta("embedding_dims");
    const dims = knownDims ? Number(knownDims) : this.store.cacheDimsFor(model) ?? await this.embedder.dimensions();
    this.store.ensureVectorTable(dims, model);
    const style = resolvePromptStyle(model, this.cfg.embedding.promptStyle);
    const batchSize = this.cfg.embedding.batchSize;
    const total = pendingIds.length;
    let done = 0;
    let fromCache = 0;
    const progress = (currentFile) => onProgress?.({
      phase: "embed",
      repo: repoName,
      filesDone: 0,
      filesTotal: 0,
      chunks: total,
      chunksDone: done,
      chunksTotal: total,
      currentFile
    });
    progress();
    let misses = [];
    const drainMisses = async (flushAll) => {
      while (misses.length >= batchSize || flushAll && misses.length > 0) {
        const batch = misses.slice(0, batchSize);
        let vectors;
        try {
          vectors = await this.embedBatchWithRetry(batch.map((m) => m.text));
        } catch {
          return false;
        }
        if (vectors[0] && vectors[0].length !== dims) {
          throw new Error(
            `Model ${model} produces ${vectors[0].length}-dim vectors, but the index stores ${dims}-dim vectors. The index must be rebuilt: run \`codeseekr reset\` to erase it, then re-run \`codeseekr index\` for each project.`
          );
        }
        const rows = [];
        const cacheRows = [];
        for (let i = 0; i < batch.length; i++) {
          const blob = Buffer.from(new Float32Array(vectors[i]).buffer);
          rows.push({ chunkId: batch[i].chunkId, repoId: batch[i].repoId, embedding: blob });
          cacheRows.push({ hash: batch[i].hash, dims, embedding: blob });
        }
        this.store.insertEmbeddings(rows);
        if (cacheCfg.enabled) {
          this.store.putCachedEmbeddings(model, cacheRows, { replace: opts.noCache });
        }
        done += batch.length;
        misses = misses.slice(batchSize);
        progress(batch[batch.length - 1].relPath);
      }
      return true;
    };
    for (let i = 0; i < pendingIds.length; i += EMBED_WINDOW) {
      const slice = pendingIds.slice(i, i + EMBED_WINDOW);
      const byId = new Map(this.store.getPendingChunks(slice).map((c2) => [c2.id, c2]));
      const window = slice.map((id) => byId.get(id)).filter((c2) => c2 !== void 0);
      const texts = window.map((c2) => embedText(c2, style));
      const hashes = texts.map(sha256);
      const cached = lookupCache ? this.store.getCachedEmbeddings(model, hashes) : /* @__PURE__ */ new Map();
      const hitRows = [];
      for (let j = 0; j < window.length; j++) {
        const blob = cached.get(hashes[j]);
        if (blob) {
          hitRows.push({ chunkId: window[j].id, repoId: window[j].repoId, embedding: blob });
        } else {
          misses.push({
            chunkId: window[j].id,
            repoId: window[j].repoId,
            relPath: window[j].relPath,
            text: texts[j],
            hash: hashes[j]
          });
        }
      }
      if (hitRows.length) {
        this.store.insertEmbeddings(hitRows);
        fromCache += hitRows.length;
        done += hitRows.length;
        progress(window[window.length - 1]?.relPath);
      }
      if (!await drainMisses(false)) {
        return finish({ embedded: done, fromCache, pending: total - done });
      }
    }
    if (!await drainMisses(true)) {
      return finish({ embedded: done, fromCache, pending: total - done });
    }
    return finish({ embedded: done, fromCache, pending: 0 });
  }
  /** Embed one batch, retrying once before giving up. */
  async embedBatchWithRetry(texts) {
    try {
      return await this.embedder.embed(texts);
    } catch {
      return await this.embedder.embed(texts);
    }
  }
  /** Idempotent D7 seeding (meta-flag-guarded inside the store). */
  seedCache() {
    const style = resolvePromptStyle(this.embedder.model, this.cfg.embedding.promptStyle);
    this.store.seedEmbedCacheFrom(
      this.embedder.model,
      (relPath, symbol, content) => embedText({ relPath, symbol, content }, style),
      sha256
    );
  }
  /**
   * Compute index drift for an already-registered repo without embedding:
   * how many files are new or changed, and how many were deleted from disk.
   * Read-only — it walks, trusts stat-clean files, and hashes only the rest;
   * it never writes. Backs `reindex --dry-run` and the `doctor` staleness
   * check.
   */
  checkRepo(repo) {
    const root = path7.resolve(repo.path);
    if (!fs5.existsSync(root) || !fs5.statSync(root).isDirectory()) {
      throw new Error(`Not a directory: ${root}`);
    }
    const files = walkRepo(root, {
      skipExts: repo.skipExts ? new Set(repo.skipExts) : void 0,
      excludes: repo.excludes
    });
    const known = this.store.getFileState(repo.id);
    const seen = /* @__PURE__ */ new Set();
    let changed = 0;
    for (const f of files) {
      seen.add(f.relPath);
      const prev = known.get(f.relPath);
      if (statClean(prev, Math.floor(f.mtimeMs), f.size)) continue;
      const hash = hashFile(f.absPath);
      if (!hash) continue;
      if (prev?.hash !== hash) changed++;
    }
    let deleted = 0;
    for (const relPath of known.keys()) if (!seen.has(relPath)) deleted++;
    return { repo, scanned: files.length, changed, deleted };
  }
};
function embedText(c2, style) {
  const header = c2.symbol ? `${c2.relPath} :: ${c2.symbol}` : c2.relPath;
  return formatDocText(`${header}
${c2.content}`, style);
}
function sha256(s) {
  return crypto2.createHash("sha256").update(s).digest("hex");
}
function statClean(prev, mtime, size) {
  return prev !== void 0 && prev.size !== null && prev.mtime === mtime && prev.size === size && prev.indexedAt - mtime >= RACY_MTIME_MS;
}
function hashFile(absPath) {
  const buf = readBytes(absPath);
  return buf === null ? null : sha256Buf(buf);
}
function sha256Buf(buf) {
  return crypto2.createHash("sha256").update(buf).digest("hex");
}
function readBytes(absPath) {
  try {
    return fs5.readFileSync(absPath);
  } catch {
    return null;
  }
}
function decodeText(buf) {
  const probe = buf.subarray(0, 8192);
  if (probe.includes(0)) return null;
  return buf.toString("utf8");
}

// src/search/hybrid.ts
var HybridSearch = class {
  constructor(store, embedder, cfg) {
    this.store = store;
    this.embedder = embedder;
    this.cfg = cfg;
  }
  store;
  embedder;
  cfg;
  async search(query, options = {}) {
    const limit = options.limit ?? 5;
    const mode = options.mode ?? "hybrid";
    const repoIds = this.resolveRepoIds(options.repos);
    if (repoIds && repoIds.length === 0) return [];
    const [queryVec] = await this.embedQueries([query], mode);
    return this.runRRFMulti([{ text: query, vec: queryVec }], limit, repoIds, mode);
  }
  /**
   * Run a separate RRF pass per repo and return one ranked list per repo.
   * Fixes the cross-repo starvation that occurs when all repo IDs are fused
   * into a single pool — a dominant repo can exhaust the k-slot budget and
   * leave other repos with no candidates.
   */
  async searchPerRepo(query, options = {}) {
    const limit = options.limit ?? 5;
    const mode = options.mode ?? "hybrid";
    const repos2 = this.resolveNamedRepos(options.repos);
    if (repos2.length === 0) return [];
    const [queryVec] = await this.embedQueries([query], mode);
    return repos2.map((repo) => ({
      repo,
      results: this.runRRFMulti([{ text: query, vec: queryVec }], limit, [repo.id], mode)
    }));
  }
  /**
   * Fuse multiple queries into one ranked result set. All queries are embedded
   * in a single batch call, then their dense + sparse candidates are accumulated
   * into a shared RRF map (deduped by chunkId). Useful when a concept spans
   * multiple phrasings — avoids serial searches and cross-query rank inflation.
   */
  async searchMulti(queries, options = {}) {
    if (queries.length === 0) return [];
    const limit = options.limit ?? 5;
    const mode = options.mode ?? "hybrid";
    const repoIds = this.resolveRepoIds(options.repos);
    if (repoIds && repoIds.length === 0) return [];
    const vecs = await this.embedQueries(queries, mode);
    return this.runRRFMulti(queries.map((text, i) => ({ text, vec: vecs[i] })), limit, repoIds, mode);
  }
  /**
   * Multi-query search with per-repo balancing: combines `searchMulti`'s query
   * fusion with `searchPerRepo`'s starvation fix. Each named repo gets its own
   * RRF pass over all queries, so fusing phrasings with `-q` can no longer let a
   * dominant repo exhaust the slot budget and starve the others. All queries are
   * embedded once (single batch) and reused across every repo pass.
   */
  async searchMultiPerRepo(queries, options = {}) {
    if (queries.length === 0) return [];
    const limit = options.limit ?? 5;
    const mode = options.mode ?? "hybrid";
    const repos2 = this.resolveNamedRepos(options.repos);
    if (repos2.length === 0) return [];
    const vecs = await this.embedQueries(queries, mode);
    const pairs = queries.map((text, i) => ({ text, vec: vecs[i] }));
    return repos2.map((repo) => ({ repo, results: this.runRRFMulti(pairs, limit, [repo.id], mode) }));
  }
  /**
   * Core RRF pipeline: accepts one or more (text, vec) pairs and fuses all their
   * dense + sparse candidates into a single ranked result set. Dedup is inherent
   * (same chunkId accumulates contributions from every query). Path-weighted and
   * capped to maxPerFile chunks per file.
   *
   * Multi-repo scope (several named repos, or no filter over a multi-repo
   * store) runs each retriever per repo and fuses within-repo ranks, so a
   * dominant repo can no longer exhaust the candidate budget and starve the
   * others: every repo's best hit enters the fusion at rank 1. Genuinely
   * better matches still win — they collect contributions from both arms and
   * multiple queries, which single-repo junk does not.
   */
  runRRFMulti(queries, limit, repoIds, mode = "hybrid") {
    const k = Math.max(this.cfg.search.candidates, limit);
    const rrfK = this.cfg.search.rrfK;
    const useDense = mode !== "keyword";
    const useSparse = mode !== "semantic" || queries.every((q) => !q.vec);
    const scope = repoIds ?? this.store.listRepos().map((r) => r.id);
    const pools = scope.length > 1 ? scope.map((id) => [id]) : [repoIds];
    const fused = /* @__PURE__ */ new Map();
    for (const { text, vec } of queries) {
      for (const pool2 of pools) {
        const dense = useDense && vec ? this.store.denseSearch(vec, k, pool2) : [];
        const sparse = useSparse ? this.store.bm25Search(text, k, pool2) : [];
        dense.forEach((hit, i) => {
          const rank = i + 1;
          const e = fused.get(hit.chunkId) ?? { score: 0 };
          e.score += 1 / (rrfK + rank);
          e.denseRank = e.denseRank === void 0 ? rank : Math.min(e.denseRank, rank);
          fused.set(hit.chunkId, e);
        });
        sparse.forEach((hit, i) => {
          const rank = i + 1;
          const e = fused.get(hit.chunkId) ?? { score: 0 };
          e.score += 1 / (rrfK + rank);
          e.bm25Rank = e.bm25Rank === void 0 ? rank : Math.min(e.bm25Rank, rank);
          fused.set(hit.chunkId, e);
        });
      }
    }
    const candidates = [...fused.entries()];
    const chunkMap = this.store.getChunks(candidates.map(([id]) => id));
    const { docPenalty, testPenalty, maxPerFile } = this.cfg.search;
    const scored = candidates.map(([id, meta]) => {
      const chunk = chunkMap.get(id);
      if (!chunk) return null;
      const adjusted = meta.score * pathWeight(chunk.relPath, docPenalty, testPenalty);
      return { chunk, meta, adjusted };
    }).filter((x) => x !== null).sort(
      (a, b) => b.adjusted - a.adjusted || (a.meta.denseRank ?? Infinity) - (b.meta.denseRank ?? Infinity) || a.chunk.id - b.chunk.id
    );
    const perFile = /* @__PURE__ */ new Map();
    const results = [];
    for (const { chunk, meta, adjusted } of scored) {
      const n = perFile.get(chunk.relPath) ?? 0;
      if (n >= maxPerFile) continue;
      perFile.set(chunk.relPath, n + 1);
      results.push({ ...chunk, score: adjusted, denseRank: meta.denseRank, bm25Rank: meta.bm25Rank });
      if (results.length >= limit) break;
    }
    return results;
  }
  /**
   * Whether a search at `mode` would run without its dense arm: the index has
   * no vectors yet (structural-only phase 1, or nothing embedded). The one
   * degrade token everywhere is "keyword-only" — search stderr,
   * `status.searchMode`, and the context bundle's `degraded` field all use it.
   */
  isDegraded(mode = "hybrid") {
    return mode !== "keyword" && !this.store.hasVectors;
  }
  /**
   * Embed the queries for the dense arm, honoring the search mode. In
   * `keyword` mode no vectors are needed, so we skip the embedder entirely —
   * that avoids loading the MLX model at all, making keyword search fast and
   * usable even when the runtime is cold. Returns undefined vectors in that case.
   *
   * Degradation: when the index has no vectors yet (phase 1 only), or the query
   * embedding itself fails, the dense leg is dropped and the search runs
   * BM25-only with a one-line `mode: keyword-only` notice on stderr (stdout
   * stays clean for --json consumers).
   */
  async embedQueries(queries, mode) {
    if (mode === "keyword") return queries.map(() => void 0);
    if (!this.store.hasVectors) {
      this.warnKeywordOnly("index has no embeddings yet \u2014 run `codeseekr index` to finish phase 2");
      return queries.map(() => void 0);
    }
    try {
      const vecs = await this.embedder.embed(queries.map((q) => this.formatQuery(q)));
      if (vecs[0] && vecs[0].length !== this.store.embeddingDims) {
        this.warnKeywordOnly(
          `index was embedded with a different model (${this.store.embeddingDims}-dim vs ${vecs[0].length}-dim) \u2014 run \`codeseekr reset\`, then re-index`
        );
        return queries.map(() => void 0);
      }
      return vecs;
    } catch {
      this.warnKeywordOnly("query embedding failed");
      return queries.map(() => void 0);
    }
  }
  warnedKeywordOnly = false;
  warnKeywordOnly(why) {
    if (this.warnedKeywordOnly) return;
    this.warnedKeywordOnly = true;
    console.error(`mode: keyword-only (${why})`);
  }
  formatQuery(query) {
    const style = resolvePromptStyle(this.embedder.model, this.cfg.embedding.promptStyle);
    return formatQueryText(query, style, this.cfg.embedding.queryInstruction);
  }
  /** undefined → no SQL filter (all repos). Named repos not found are silently skipped. */
  resolveRepoIds(names) {
    if (!names || names.length === 0) return void 0;
    return this.resolveNamedRepos(names).map((r) => r.id);
  }
  /** No names → all registered repos. Named repos not found are silently skipped. */
  resolveNamedRepos(names) {
    if (!names || names.length === 0) return this.store.listRepos();
    const repos2 = [];
    for (const name of names) {
      const repo = this.store.getRepoByName(name) ?? this.store.getRepoByPath(name);
      if (repo) repos2.push(repo);
    }
    return repos2;
  }
};

// src/search/resolve.ts
function resolveCallee(defs, fromRelPath) {
  if (defs.length === 0) return void 0;
  const sameFile = defs.find((d) => d.relPath === fromRelPath);
  if (sameFile) return sameFile;
  let best;
  let bestShared = 0;
  let tied = false;
  for (const d of defs) {
    const shared = sharedDirSegments(d.relPath, fromRelPath);
    if (shared > bestShared) {
      best = d;
      bestShared = shared;
      tied = false;
    } else if (shared === bestShared && shared > 0) {
      tied = true;
    }
  }
  if (best && !tied) return best;
  return defs.length === 1 ? defs[0] : void 0;
}
function sharedDirSegments(a, b) {
  const as = a.split("/").slice(0, -1);
  const bs = b.split("/").slice(0, -1);
  let n = 0;
  while (n < as.length && n < bs.length && as[n] === bs[n]) n++;
  return n;
}

// src/search/context.ts
var DEFAULT_HITS = 3;
var MAX_HITS = 10;
var DEFAULT_CALLERS = 5;
var DEFAULT_CALLEES = 5;
var DEFINITIONS_CAP = 5;
async function buildContext(store, searcher, query, opts = {}) {
  const limit = Math.min(Math.max(opts.limit ?? DEFAULT_HITS, 1), MAX_HITS);
  const callerCap = opts.callers ?? DEFAULT_CALLERS;
  const calleeCap = opts.callees ?? DEFAULT_CALLEES;
  const degraded = searcher.isDegraded("hybrid");
  const results = await searcher.search(query, { limit, repos: opts.repos });
  const hits = results.map((hit) => enrichHit(store, hit, callerCap, calleeCap));
  const bundle = { query, hits };
  if (degraded) {
    bundle.degraded = "keyword-only";
    bundle.hint = "index has no embeddings yet \u2014 ranking is BM25-only; run `codeseekr index` to finish phase 2 (structural enrichment is unaffected)";
  }
  return bundle;
}
function enrichHit(store, hit, callerCap, calleeCap) {
  const out = { hit, definitions: [], callers: [], callees: [] };
  if (!hit.symbol) return out;
  const leaf = hit.symbol.split(".").pop();
  const repoIds = [hit.repoId];
  const truncated = {};
  const defs = store.getSymbolsByName(leaf, repoIds, DEFINITIONS_CAP + 2).filter((s) => !isSelf(s, hit));
  if (defs.length > DEFINITIONS_CAP) truncated.definitions = DEFINITIONS_CAP;
  out.definitions = defs.slice(0, DEFINITIONS_CAP).map(toSymbolRef);
  if (callerCap > 0) {
    const groups = store.getCallersOf(leaf, repoIds, callerCap + 1);
    if (groups.length > callerCap) truncated.callers = callerCap;
    out.callers = groups.slice(0, callerCap).map((g) => ({
      callerNamePath: g.callerNamePath,
      relPath: g.relPath,
      absPath: g.absPath,
      line: g.line,
      count: g.count
    }));
  }
  if (calleeCap > 0) {
    const edges = store.getCallEdgesInRange(
      hit.repoId,
      hit.relPath,
      hit.startLine,
      hit.endLine,
      calleeCap
    );
    out.callees = edges.map((e) => {
      const ref = { name: e.calleeName, line: e.line };
      const defs2 = store.getSymbolsByName(e.calleeName, repoIds, DEFINITIONS_CAP);
      const local = resolveCallee(defs2, hit.relPath);
      if (local) ref.definition = toSymbolRef(local);
      return ref;
    });
  }
  if (truncated.callers !== void 0 || truncated.definitions !== void 0) {
    out.truncated = truncated;
  }
  return out;
}
function isSelf(s, hit) {
  return s.relPath === hit.relPath && s.startLine >= hit.startLine && s.endLine <= hit.endLine && (s.namePath === hit.symbol || s.name === hit.symbol);
}
function toSymbolRef(s) {
  return {
    name: s.name,
    namePath: s.namePath,
    relPath: s.relPath,
    absPath: s.absPath,
    startLine: s.startLine,
    endLine: s.endLine,
    kind: s.kind,
    ...s.signature ? { signature: s.signature } : {},
    repo: s.repoName
  };
}

// src/search/fused.ts
import fs6 from "node:fs";
var OUTPUT_CONTRACT = "Each block below is verbatim, current on-disk source. Treat each block as a Read you have already performed \u2014 do not re-open these files. Truncated blocks carry a continuation hint; refs (called by / calls / also defined) are answers, not files to open.";
var DEFAULT_LIMIT = 5;
var CALLER_CAP = 5;
var CALLEE_CAP = 5;
var DEFINITIONS_CAP2 = 3;
async function fusedSearch(store, searcher, cfg, query, opts = {}) {
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const mode = opts.mode ?? "hybrid";
  const maxLines = opts.maxBlockLines ?? cfg.search.maxBlockLines;
  const degraded = searcher.isDegraded(mode);
  const allQueries = [query, ...opts.queries ?? []];
  const results = allQueries.length > 1 ? await searcher.searchMulti(allQueries, { limit, repos: opts.repos, mode }) : await searcher.search(query, { limit, repos: opts.repos, mode });
  const blockKey = (repoId, relPath, start) => `${repoId}\0${relPath}\0${start}`;
  const seen = /* @__PURE__ */ new Map();
  const groups = /* @__PURE__ */ new Map();
  for (const hit of results) {
    const sym = store.getEnclosingSymbol(hit.repoId, hit.relPath, hit.startLine, hit.endLine);
    const start = sym?.startLine ?? hit.startLine;
    const key = blockKey(hit.repoId, hit.relPath, start);
    if (seen.has(key)) continue;
    const block = buildBlock(store, cfg, hit, sym, maxLines);
    seen.set(key, block);
    const gk = `${hit.repoId}\0${hit.relPath}`;
    let group = groups.get(gk);
    if (!group) {
      group = { repo: hit.repoName, relPath: hit.relPath, absPath: hit.absPath, blocks: [] };
      groups.set(gk, group);
    }
    group.blocks.push(block);
  }
  const files = [...groups.values()];
  for (const g of files) g.blocks.sort((a, b) => a.startLine - b.startLine);
  const out = { query, contract: OUTPUT_CONTRACT, files };
  if (degraded) {
    out.degraded = "keyword-only";
    out.hint = "index has no embeddings yet \u2014 ranking is BM25-only; run `codeseekr index` to finish phase 2 (structural enrichment is unaffected)";
  }
  return out;
}
function buildBlock(store, cfg, hit, sym, maxLines) {
  const startLine = sym?.startLine ?? hit.startLine;
  const symbolEndLine = sym?.endLine ?? hit.endLine;
  const symbolPath = sym?.namePath ?? hit.symbol;
  const { body, endLine, truncated } = readBody(hit.absPath, startLine, symbolEndLine, maxLines, hit.content);
  const block = {
    symbol: symbolPath,
    kind: sym?.kind ?? hit.kind,
    language: hit.language,
    startLine,
    endLine,
    body,
    score: hit.score,
    callers: [],
    coverage: { covered: false, tests: [] },
    callees: [],
    definitions: []
  };
  if (truncated) block.truncated = truncated;
  const leaf = symbolPath?.split(".").pop();
  if (!leaf) return block;
  const repoIds = [hit.repoId];
  const callerGroups = store.getCallersOf(leaf, repoIds, CALLER_CAP * 3);
  for (const g of callerGroups) {
    const ref = {
      callerNamePath: g.callerNamePath,
      relPath: g.relPath,
      absPath: g.absPath,
      line: g.line,
      count: g.count
    };
    if (pathClass(g.relPath) === "test") {
      if (block.coverage.tests.length < CALLER_CAP) block.coverage.tests.push(ref);
    } else if (block.callers.length < CALLER_CAP) {
      block.callers.push(ref);
    }
  }
  block.coverage.covered = block.coverage.tests.length > 0;
  const edges = store.getCallEdgesInRange(hit.repoId, hit.relPath, startLine, symbolEndLine, CALLEE_CAP);
  block.callees = edges.map((e) => {
    const ref = { name: e.calleeName, line: e.line };
    const defs = store.getSymbolsByName(e.calleeName, repoIds, DEFINITIONS_CAP2 + 2);
    const local = resolveCallee(defs, hit.relPath);
    if (local) ref.definition = toSymbolRef2(local);
    return ref;
  });
  block.definitions = store.getSymbolsByName(leaf, repoIds, DEFINITIONS_CAP2 + 2).filter((s) => !(s.relPath === hit.relPath && s.startLine === startLine)).slice(0, DEFINITIONS_CAP2).map(toSymbolRef2);
  return block;
}
function readBody(absPath, startLine, endLine, maxLines, fallback) {
  let lines;
  try {
    lines = fs6.readFileSync(absPath, "utf8").split("\n");
  } catch {
    return { body: fallback, endLine };
  }
  if (startLine > lines.length) return { body: fallback, endLine };
  const wantEnd = Math.min(endLine, lines.length);
  const total = wantEnd - startLine + 1;
  if (maxLines > 0 && total > maxLines) {
    const cutEnd = startLine + maxLines - 1;
    return {
      body: lines.slice(startLine - 1, cutEnd).join("\n"),
      endLine: cutEnd,
      truncated: {
        atLine: cutEnd,
        symbolEndLine: wantEnd,
        hint: `truncated at line ${cutEnd} of ${wantEnd} \u2014 continue with: Read ${absPath} offset=${cutEnd + 1}`
      }
    };
  }
  return { body: lines.slice(startLine - 1, wantEnd).join("\n"), endLine: wantEnd };
}
function toSymbolRef2(s) {
  return {
    name: s.name,
    namePath: s.namePath,
    relPath: s.relPath,
    absPath: s.absPath,
    startLine: s.startLine,
    endLine: s.endLine,
    kind: s.kind,
    ...s.signature ? { signature: s.signature } : {},
    repo: s.repoName
  };
}

// src/search/similar.ts
import fs7 from "node:fs";
import path8 from "node:path";
var DEFAULT_LIMIT2 = 5;
var DEFAULT_THRESHOLD = 0.5;
var CANDIDATE_MULTIPLIER = 4;
var SimilarUnavailableError = class extends Error {
  constructor() {
    super("similar requires embeddings \u2014 the index is keyword-only; run `codeseekr index` to finish phase 2");
  }
};
function resolveTarget(store, target, cwd) {
  let filePart = target;
  let startLine;
  let endLine;
  const m = target.match(/^(.*):(\d+)(?:-(\d+))?$/);
  if (m) {
    filePart = m[1];
    startLine = parseInt(m[2], 10);
    endLine = m[3] ? parseInt(m[3], 10) : startLine;
  }
  const candidates = [];
  if (path8.isAbsolute(filePart)) {
    candidates.push({ absPath: filePart });
  } else {
    candidates.push({ absPath: path8.resolve(cwd, filePart) });
  }
  for (const repo of store.listRepos()) {
    candidates.push({ absPath: path8.join(repo.path, filePart), repoId: repo.id, relPath: filePart });
  }
  for (const c2 of candidates) {
    if (fs7.existsSync(c2.absPath)) {
      if (c2.repoId === void 0) {
        for (const repo of store.listRepos()) {
          const rel = path8.relative(repo.path, c2.absPath);
          if (!rel.startsWith("..") && !path8.isAbsolute(rel)) {
            return { ...c2, repoId: repo.id, relPath: rel, startLine, endLine };
          }
        }
      }
      return { ...c2, startLine, endLine };
    }
  }
  throw new Error(`cannot resolve "${filePart}" \u2014 not on disk relative to the cwd or any registered repo root`);
}
function readTarget(t) {
  const lines = fs7.readFileSync(t.absPath, "utf8").split("\n");
  const start = t.startLine ?? 1;
  const end = Math.min(t.endLine ?? lines.length, lines.length);
  return lines.slice(start - 1, end).join("\n");
}
async function similarSearch(store, embedder, cfg, input, opts = {}) {
  if (!store.hasVectors) throw new SimilarUnavailableError();
  const limit = opts.limit ?? DEFAULT_LIMIT2;
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD;
  const repoIds = resolveRepoIds(store, opts.repos);
  if (repoIds && repoIds.length === 0) return [];
  const style = resolvePromptStyle(embedder.model, cfg.embedding.promptStyle);
  const text = formatQueryText(input.text, style, cfg.embedding.similarInstruction);
  const [vec] = await embedder.embed([text]);
  assertDimsMatch(store, vec);
  const hits = store.denseSearch(vec, limit * CANDIDATE_MULTIPLIER, repoIds);
  const chunkMap = store.getChunks(hits.map((h) => h.chunkId));
  const { maxPerFile } = cfg.search;
  const perFile = /* @__PURE__ */ new Map();
  const out = [];
  for (const h of hits) {
    const chunk = chunkMap.get(h.chunkId);
    if (!chunk) continue;
    const similarity = 1 - h.distance;
    if (similarity < threshold) break;
    if (isSelf2(chunk, input)) continue;
    const fileKey = `${chunk.repoId} ${chunk.relPath}`;
    const n = perFile.get(fileKey) ?? 0;
    if (n >= maxPerFile) continue;
    perFile.set(fileKey, n + 1);
    out.push({ ...chunk, similarity });
    if (out.length >= limit) break;
  }
  return out;
}
function assertDimsMatch(store, vec) {
  if (vec.length !== store.embeddingDims) {
    throw new Error(
      `index was embedded with a different model (${store.embeddingDims}-dim vs ${vec.length}-dim) \u2014 run \`codeseekr reset\`, then re-index`
    );
  }
}
function isSelf2(chunk, input) {
  const s = input.source;
  if (!s) return false;
  if (s.repoId !== void 0 && chunk.repoId !== s.repoId) return false;
  if (chunk.relPath !== s.relPath) return false;
  return chunk.startLine <= s.endLine && chunk.endLine >= s.startLine;
}
function resolveRepoIds(store, names) {
  if (!names || names.length === 0) return void 0;
  const ids = [];
  for (const n of names) {
    const repo = store.getRepoByName(n) ?? store.getRepoByPath(n);
    if (repo) ids.push(repo.id);
  }
  return ids;
}

// src/search/dupes.ts
var DEFAULT_THRESHOLD2 = 0.88;
var DEFAULT_LIMIT3 = 50;
var DIFF_THRESHOLD = 0.9;
var MIN_BLOCK_LINES = 3;
var MIN_BLOCK_CHARS = 80;
function dupesReport(store, opts = {}) {
  if (!store.hasVectors) throw new SimilarUnavailableError();
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD2;
  const limit = opts.limit ?? DEFAULT_LIMIT3;
  const repoIds = resolveRepoIds2(store, opts.repos);
  const seen = /* @__PURE__ */ new Set();
  const pairs = [];
  for (const row of store.iterateEmbedded(repoIds)) {
    if (pathClass(row.relPath) !== "src") continue;
    const hits = store.denseSearch(row.embedding, 6, repoIds);
    for (const h of hits) {
      if (h.chunkId === row.chunkId) continue;
      const similarity = 1 - h.distance;
      if (similarity < threshold) break;
      const key = row.chunkId < h.chunkId ? `${row.chunkId}:${h.chunkId}` : `${h.chunkId}:${row.chunkId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const chunks = store.getChunks([row.chunkId, h.chunkId]);
      const a = chunks.get(row.chunkId);
      const b = chunks.get(h.chunkId);
      if (!a || !b) continue;
      if (pathClass(b.relPath) !== "src") continue;
      if (a.repoId === b.repoId && a.relPath === b.relPath) continue;
      pairs.push({
        kind: a.repoId === b.repoId ? "duplicate" : "twin",
        similarity,
        a: toRef(a),
        b: toRef(b)
      });
    }
  }
  pairs.sort((x, y) => y.similarity - x.similarity);
  return pairs.slice(0, limit);
}
async function dupesDiff(store, embedder, cfg, diffText, opts = {}) {
  if (!store.hasVectors) throw new SimilarUnavailableError();
  const threshold = opts.threshold ?? DIFF_THRESHOLD;
  const repoIds = resolveRepoIds2(store, opts.repos);
  const blocks = addedBlocks(diffText);
  if (blocks.length === 0) return [];
  const style = resolvePromptStyle(embedder.model, cfg.embedding.promptStyle);
  const texts = blocks.map((b) => formatQueryText(b.text, style, cfg.embedding.similarInstruction));
  const vectors = await embedder.embed(texts);
  if (vectors[0]) assertDimsMatch(store, vectors[0]);
  const out = [];
  for (let i = 0; i < blocks.length; i++) {
    const hits = store.denseSearch(vectors[i], 3, repoIds);
    for (const h of hits) {
      const similarity = 1 - h.distance;
      if (similarity < threshold) break;
      const chunk = store.getChunks([h.chunkId]).get(h.chunkId);
      if (!chunk) continue;
      if (blocks[i].file.endsWith(chunk.relPath) || chunk.relPath.endsWith(blocks[i].file)) continue;
      out.push({
        file: blocks[i].file,
        startLine: blocks[i].startLine,
        endLine: blocks[i].endLine,
        existing: { ...toRef(chunk), similarity }
      });
    }
  }
  out.sort((x, y) => y.existing.similarity - x.existing.similarity);
  return out.slice(0, opts.limit ?? DEFAULT_LIMIT3);
}
function addedBlocks(diffText) {
  const out = [];
  let file = "";
  let newLine = 0;
  let run2 = [];
  let runStart = 0;
  const flush = () => {
    if (run2.length >= MIN_BLOCK_LINES && run2.join("\n").trim().length >= MIN_BLOCK_CHARS) {
      out.push({ file, startLine: runStart, endLine: runStart + run2.length - 1, text: run2.join("\n") });
    }
    run2 = [];
  };
  for (const line of diffText.split("\n")) {
    if (line.startsWith("+++ ")) {
      flush();
      file = line.slice(4).replace(/^b\//, "").trim();
    } else if (line.startsWith("@@")) {
      flush();
      const m = line.match(/\+(\d+)/);
      newLine = m ? parseInt(m[1], 10) : 0;
    } else if (line.startsWith("+")) {
      if (run2.length === 0) runStart = newLine;
      run2.push(line.slice(1));
      newLine++;
    } else {
      flush();
      if (!line.startsWith("-") && !line.startsWith("\\")) newLine++;
    }
  }
  flush();
  return out;
}
function toRef(c2) {
  return {
    repo: c2.repoName,
    relPath: c2.relPath,
    absPath: c2.absPath,
    startLine: c2.startLine,
    endLine: c2.endLine,
    ...c2.symbol ? { symbol: c2.symbol } : {}
  };
}
function resolveRepoIds2(store, names) {
  if (!names || names.length === 0) return void 0;
  const ids = [];
  for (const n of names) {
    const repo = store.getRepoByName(n) ?? store.getRepoByPath(n);
    if (repo) ids.push(repo.id);
  }
  return ids;
}

// src/search/graph.ts
var DEFAULT_DEPTH = 2;
var MAX_DEPTH = 4;
var DEFAULT_PER_NODE = 5;
var DEFAULT_MAX_NODES = 50;
var DEFAULT_AMBIGUITY_CAP = 3;
var DEFINITIONS_SHOWN = 10;
function buildCallerGraph(store, name, opts = {}) {
  const depth = clamp(opts.depth ?? DEFAULT_DEPTH, 1, MAX_DEPTH);
  const perNode = Math.max(opts.perNode ?? DEFAULT_PER_NODE, 1);
  const maxNodes = Math.max(opts.maxNodes ?? DEFAULT_MAX_NODES, 1);
  const ambiguityCap = Math.max(opts.ambiguityCap ?? DEFAULT_AMBIGUITY_CAP, 1);
  const repoIds = opts.repoIds;
  const leaf = name.split(".").pop();
  let definitions = store.getSymbolsByName(leaf, repoIds, DEFINITIONS_SHOWN);
  if (name.includes(".")) {
    definitions = definitions.filter((d) => d.namePath === name || d.namePath.endsWith(`.${name}`));
  }
  const expandedLeafs = /* @__PURE__ */ new Set([leaf]);
  let nodes = 0;
  let budgetHit = false;
  const expand = (calleeLeaf2, level) => {
    const groups = store.getCallersOf(calleeLeaf2, repoIds, perNode + 1);
    const truncated = groups.length > perNode;
    const children = [];
    for (const g of groups.slice(0, perNode)) {
      if (nodes >= maxNodes) {
        budgetHit = true;
        break;
      }
      nodes++;
      const node = {
        callerNamePath: g.callerNamePath,
        relPath: g.relPath,
        absPath: g.absPath,
        repoName: g.repoName,
        line: g.line,
        count: g.count,
        depth: level,
        children: []
      };
      children.push(node);
      const callerLeaf = g.callerNamePath?.split(".").pop();
      if (!callerLeaf) {
        node.stop = "top-level";
        continue;
      }
      if (expandedLeafs.has(callerLeaf)) {
        node.stop = "repeat";
        continue;
      }
      if (nodes >= maxNodes) {
        node.stop = "budget";
        budgetHit = true;
        continue;
      }
      const defs = store.getSymbolsByName(callerLeaf, repoIds, ambiguityCap + 1);
      node.definitions = defs.length;
      if (defs.length > ambiguityCap) {
        node.stop = "ambiguous";
        continue;
      }
      if (level >= depth) {
        if (store.getCallersOf(callerLeaf, repoIds, 1).length > 0) node.stop = "depth";
        continue;
      }
      expandedLeafs.add(callerLeaf);
      const r = expand(callerLeaf, level + 1);
      node.children = r.children;
      if (r.truncated) node.truncated = true;
    }
    return { children, truncated };
  };
  const root = expand(leaf, 1);
  return {
    callee: leaf,
    definitions,
    roots: root.children,
    nodes,
    truncated: budgetHit || root.truncated
  };
}
function clamp(n, lo, hi) {
  return Math.min(Math.max(n, lo), hi);
}

// src/index.ts
function globToRegExp(glob) {
  const esc = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const body = esc.replace(/\*\*/g, "\0").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/ /g, ".*");
  return new RegExp(`^${body}$`);
}
var Codeseekr = class {
  config;
  store;
  embedder;
  indexer;
  searcher;
  constructor(config) {
    this.config = loadConfig(config);
    this.store = new Store(dbPath(this.config));
    this.embedder = createEmbedder(this.config);
    this.indexer = new Indexer(this.store, this.embedder, this.config);
    this.searcher = new HybridSearch(this.store, this.embedder, this.config);
  }
  /** Index or re-index a single repository path. `embed: false` runs phase 1 only. */
  indexRepo(repoPath, opts = {}) {
    return this.indexer.indexRepo(repoPath, opts.name, opts.onProgress, {
      force: opts.force,
      ignoreGitignore: opts.ignoreGitignore,
      skipExts: opts.skipExts,
      excludes: opts.excludes,
      embed: opts.embed,
      noCache: opts.noCache
    });
  }
  /** Re-index registered repos (incremental unless force); scope with `repos`. */
  async reindexAll(opts = {}) {
    const results = [];
    for (const repo of this.resolveRepos(opts.repos)) {
      results.push(await this.indexer.indexRepo(repo.path, repo.name, opts.onProgress, {
        force: opts.force,
        skipExts: opts.skipExts,
        excludes: opts.excludes,
        embed: opts.embed,
        noCache: opts.noCache
      }));
    }
    return results;
  }
  /**
   * Incremental refresh used by search auto-refresh: re-index the named repos
   * (all when unscoped), capturing per-repo failures instead of throwing so a
   * moved repo path or a model mismatch can never block the search that
   * triggered it. `embed: false` refreshes structure only (no model load).
   * Cheap when nothing changed: the stat fast path makes a no-op refresh
   * proportional to the walk, not the repo's bytes.
   */
  async refreshIndex(opts = {}) {
    const results = [];
    const errors = [];
    for (const repo of this.resolveRepos(opts.repos)) {
      try {
        results.push(
          await this.indexer.indexRepo(repo.path, repo.name, opts.onProgress, { embed: opts.embed })
        );
      } catch (err) {
        errors.push({ repo: repo.name, error: err.message });
      }
    }
    return { results, errors };
  }
  /** Phase 2 on demand: embed every pending chunk (cache-first, resumable). */
  embedPending(opts = {}) {
    const scoped = opts.repos && opts.repos.length === 1 ? this.resolveRepos(opts.repos)[0] : void 0;
    return this.indexer.embedPending({ repoId: scoped?.id, repoName: scoped?.name, noCache: opts.noCache, onProgress: opts.onProgress });
  }
  /** Prune the embed cache with the configured limits. Returns removed counts. */
  pruneCache() {
    const { maxAgeDays, maxBytes } = this.config.embedding.cache;
    return this.store.pruneEmbedCache({ maxAgeDays, maxBytes });
  }
  /** Truncate the embed cache entirely. Returns rows removed. */
  clearCache() {
    return this.store.clearEmbedCache();
  }
  search(query, options) {
    return this.searcher.search(query, options);
  }
  searchPerRepo(query, options) {
    return this.searcher.searchPerRepo(query, options);
  }
  /** Fuse multiple queries into one ranked, deduped result set. */
  searchMulti(queries, options) {
    return this.searcher.searchMulti(queries, options);
  }
  /** Multi-query search with per-repo balancing (one RRF pass per named repo). */
  searchMultiPerRepo(queries, options) {
    return this.searcher.searchMultiPerRepo(queries, options);
  }
  /**
   * Graph-fused search (the default `search` verb): top-k chunks resolved to
   * symbol-complete on-disk bodies grouped by file, each with its 1-hop call
   * graph (callers split into production vs test coverage, resolved callees,
   * other definitions) and the treat-as-Read output contract.
   */
  searchFused(query, options) {
    return fusedSearch(this.store, this.searcher, this.config, query, options);
  }
  /**
   * Library-level context bundle (semantic hits + 1-hop blast radius). The
   * public `context` CLI verb was retired in favor of graph-fused `search`;
   * this stays for library consumers and tests.
   */
  context(query, options) {
    return buildContext(this.store, this.searcher, query, options);
  }
  /**
   * Search by example: dense-only neighborhood of a snippet or file:lines
   * range. Point `repos` at another repo for cross-platform twins.
   */
  similar(input, options) {
    return similarSearch(this.store, this.embedder, this.config, input, options);
  }
  /** Resolve a `file[:start-end]` target against the cwd and registered repos. */
  resolveSimilarTarget(target, cwd = process.cwd()) {
    const t = resolveTarget(this.store, target, cwd);
    return { ...t, text: readTarget(t) };
  }
  /** Batch near-dupe / cross-repo twin report over the existing vectors (no model load). */
  dupes(options) {
    return dupesReport(this.store, options);
  }
  /** PR hook: flag added hunks in a unified diff that already exist in the index. */
  dupesForDiff(diffText, options) {
    return dupesDiff(this.store, this.embedder, this.config, diffText, options);
  }
  /** Structural symbol listing (no model load). Pattern: exact leaf/namePath; contains % = SQL LIKE. */
  symbols(pattern, opts = {}) {
    return this.store.querySymbols({
      repoIds: this.repoIdsOrUndefined(opts.repos),
      pattern,
      kind: opts.kind,
      pathGlob: opts.pathGlob,
      language: opts.language,
      limit: opts.limit ?? 50
    });
  }
  /**
   * Grouped callers of a symbol (no model load). Dotted input: the leaf matches
   * call edges; the full path additionally filters which definitions are shown.
   */
  callers(name, opts = {}) {
    const limit = opts.limit ?? 20;
    const leaf = name.split(".").pop();
    const repoIds = this.repoIdsOrUndefined(opts.repos);
    let definitions = this.store.getSymbolsByName(leaf, repoIds, limit);
    if (name.includes(".")) {
      definitions = definitions.filter((d) => d.namePath === name || d.namePath.endsWith(`.${name}`));
    }
    let callers = this.store.getCallersOf(leaf, repoIds, opts.pathGlob ? limit * 4 : limit);
    if (opts.pathGlob) {
      const re = globToRegExp(opts.pathGlob);
      callers = callers.filter((g) => re.test(g.relPath)).slice(0, limit);
    }
    return { callee: leaf, definitions, callers };
  }
  /**
   * Transitive caller graph (no model load): `callers` applied recursively,
   * with ambiguity/repeat/depth guards so name-global edges don't compound
   * into confidently wrong paths. Dotted input filters the definitions shown;
   * the traversal always runs on the leaf (edges are leaf-name-global).
   */
  graph(name, opts = {}) {
    return buildCallerGraph(this.store, name, {
      repoIds: this.repoIdsOrUndefined(opts.repos),
      depth: opts.depth,
      perNode: opts.perNode,
      maxNodes: opts.maxNodes
    });
  }
  /** Whether structural (symbols/call_edges) data exists for the given repos. */
  hasStructuralData(repos2) {
    return this.store.hasStructuralData(this.repoIdsOrUndefined(repos2));
  }
  repoIdsOrUndefined(names) {
    if (!names || names.length === 0) return void 0;
    return this.resolveRepos(names).map((r) => r.id);
  }
  /** Fetch full chunks by id (for expanding previewed search hits). */
  getChunks(ids) {
    const map = this.store.getChunks(ids);
    return ids.map((id) => map.get(id)).filter((c2) => c2 !== void 0);
  }
  /** List all indexed chunks for a file, ordered by start line. Resolves repo by name or path. */
  getFileChunks(repoNameOrPath, relPath) {
    const repo = this.store.getRepoByName(repoNameOrPath) ?? this.store.getRepoByPath(repoNameOrPath);
    if (!repo) return [];
    return this.store.getFileChunks(repo.id, relPath);
  }
  listRepos() {
    return this.store.listRepos();
  }
  removeRepo(nameOrPath) {
    const repo = this.store.getRepoByName(nameOrPath) ?? this.store.getRepoByPath(nameOrPath);
    if (!repo) return false;
    this.store.removeRepo(repo.id);
    return true;
  }
  stats() {
    return this.store.stats();
  }
  /**
   * Whether the embedding runtime is provisioned (a Python interpreter can
   * import `mlx_embeddings`). Read-only: it never creates a venv or installs
   * anything — that is what `codeseekr setup` does.
   * Indexing and search both embed text, so they require this to be true.
   */
  runtimeReady() {
    return findReadyPython({ python: this.config.embedding.python, dataDir: this.config.dataDir }) !== null;
  }
  /** Whether at least one chunk has been indexed and is therefore searchable. */
  isIndexed() {
    return this.store.stats().chunks > 0;
  }
  /**
   * Blocking readiness for a search, using the same exit-code contract as
   * `doctor` but without its (potentially slow) staleness walk: 0 ready · 10
   * platform unsupported · 20 runtime missing · 30 not indexed. Staleness (40)
   * is deliberately omitted — a slightly stale index still returns useful hits,
   * so search should not refuse to run on it. Lets an agent issue a single
   * `search` call and branch only when it exits non-zero.
   */
  searchReadiness() {
    const appleSilicon = process.platform === "darwin" && process.arch === "arm64";
    const nodeOk = Number(process.versions.node.split(".")[0]) >= 24;
    if (!appleSilicon || !nodeOk) {
      return {
        code: 10,
        status: "environment unsupported",
        next: appleSilicon ? void 0 : "use an Apple Silicon Mac"
      };
    }
    if (!this.isIndexed()) {
      if (!this.runtimeReady()) return { code: 20, status: "runtime not provisioned", next: "codeseekr setup" };
      return { code: 30, status: "nothing indexed", next: "codeseekr index <path>" };
    }
    return { code: 0, status: "ready" };
  }
  /** Resolve repo names/paths to Repo records; empty/undefined → all repos. */
  resolveRepos(names) {
    if (!names || names.length === 0) return this.store.listRepos();
    const out = [];
    for (const n of names) {
      const repo = this.store.getRepoByName(n) ?? this.store.getRepoByPath(n);
      if (repo) out.push(repo);
    }
    return out;
  }
  /** Machine-readable index snapshot (no model load). Backs `status --json`. */
  statusReport() {
    const s = this.store.stats();
    return {
      runtimeReady: this.runtimeReady(),
      isIndexed: s.chunks > 0,
      repos: this.store.repoStats().map(({ name, path: path11, files, chunks, lastIndexedAt }) => ({
        name,
        path: path11,
        files,
        chunks,
        lastIndexedAt
      })),
      model: s.model,
      dims: s.dims,
      dataDir: this.config.dataDir,
      symbols: s.symbols,
      pendingEmbeds: s.pending,
      searchMode: this.store.hasVectors ? "hybrid" : "keyword-only",
      cache: s.cache
    };
  }
  /**
   * Paths of embed-*.sock files in dataDir that don't belong to the configured
   * model. Each is a daemon process serving a different (likely outdated) model.
   */
  staleDaemonSockets() {
    const expected = socketPathFor(this.config.dataDir, this.config.embedding.model);
    try {
      return fs8.readdirSync(this.config.dataDir).filter((f) => /^embed-[0-9a-f]{8}\.sock$/.test(f)).map((f) => path9.join(this.config.dataDir, f)).filter((p) => p !== expected);
    } catch {
      return [];
    }
  }
  /**
   * SIGTERM each daemon serving a stale socket, then delete the socket file.
   * Returns the number of sockets cleaned up.
   */
  killStaleDaemons() {
    let cleaned = 0;
    for (const sock of this.staleDaemonSockets()) {
      const r = spawnSync3("lsof", ["-t", "--", sock], { encoding: "utf8" });
      if (r.status === 0) {
        for (const line of (r.stdout ?? "").split("\n").filter(Boolean)) {
          const pid = parseInt(line, 10);
          if (pid > 0) try {
            process.kill(pid, "SIGTERM");
          } catch {
          }
        }
      }
      try {
        fs8.unlinkSync(sock);
      } catch {
      }
      cleaned++;
    }
    return cleaned;
  }
  /**
   * Read-only drift check across registered repos (no embedding). Pass repo
   * names/paths to scope; empty checks all. Backs `reindex --dry-run`.
   */
  checkStale(opts = {}) {
    return this.resolveRepos(opts.repos).map((repo) => this.indexer.checkRepo(repo));
  }
  /**
   * Aggregate health probe for agents. Never loads the model or mutates state.
   * `code` (mirrored as the process exit code by the CLI) is the contract:
   * 0 ready · 10 platform unsupported · 20 runtime missing · 30 not indexed ·
   * 40 stale.
   */
  doctor(opts = {}) {
    const appleSilicon = process.platform === "darwin" && process.arch === "arm64";
    const platform = {
      ok: appleSilicon,
      detail: appleSilicon ? `${process.platform}/${process.arch}` : `${process.platform}/${process.arch} \u2014 codeseekr requires Apple Silicon (darwin/arm64)`
    };
    const nodeMajor = Number(process.versions.node.split(".")[0]);
    const node = {
      ok: nodeMajor >= 24,
      detail: nodeMajor >= 24 ? `node ${process.versions.node}` : `node ${process.versions.node} \u2014 requires \u2265 24`
    };
    const pyVer = pythonVersion(this.config.embedding.python);
    const python = {
      ok: pyVer !== null,
      detail: pyVer ? `${this.config.embedding.python} (${pyVer[0]}.${pyVer[1]})` : `${this.config.embedding.python} not runnable`
    };
    const s = this.store.stats();
    const indexed = s.chunks > 0;
    const runtimeReady = this.runtimeReady();
    const runtime = {
      ok: runtimeReady,
      detail: runtimeReady ? "mlx_embeddings importable" : indexed ? "embedding runtime not provisioned \u2014 keyword-only search already works; run `codeseekr setup` to enable semantic search" : "embedding runtime not provisioned \u2014 run `codeseekr setup`"
    };
    const index = {
      ok: indexed,
      detail: indexed ? `${s.repos} repo(s), ${s.files} file(s), ${s.chunks} chunk(s), ${s.symbols} symbol(s)` + (s.pending > 0 ? `, ${s.pending} chunk(s) pending embed` : "") : "nothing indexed \u2014 run `codeseekr index <path>`"
    };
    const storedModel = this.store.getMeta("embedding_model");
    const configuredModel = this.config.embedding.model;
    const modelMismatch = Boolean(storedModel && storedModel !== configuredModel);
    const model = {
      ok: !modelMismatch,
      detail: modelMismatch ? `index embedded with ${storedModel}, but the configured model is ${configuredModel}; run \`codeseekr reset\`, then re-index your projects (or pass --model ${storedModel})` : storedModel ? storedModel : "n/a (nothing embedded yet)"
    };
    let stale = { ok: true, detail: indexed ? "index up to date" : "n/a (nothing indexed)" };
    if (indexed) {
      try {
        const drift = this.checkStale(opts).map((d) => ({ ...d, drift: d.changed + d.deleted }));
        const dirty = drift.filter((d) => d.drift > 0);
        stale = dirty.length === 0 ? { ok: true, detail: "index up to date" } : {
          ok: false,
          detail: `stale: ${dirty.map((d) => `${d.repo.name} (+${d.changed} changed, -${d.deleted} deleted)`).join(", ")} \u2014 run \`codeseekr reindex\``
        };
      } catch (err) {
        stale = { ok: false, detail: `could not check staleness: ${err.message}` };
      }
    }
    const staleSocks = this.staleDaemonSockets();
    const daemon = staleSocks.length === 0 ? { ok: true, detail: "no stale daemons" } : {
      ok: false,
      detail: `${staleSocks.length} stale daemon socket(s) for a different model \u2014 run \`codeseekr setup\` to clean up`
    };
    const checks = { platform, node, python, runtime, index, model, stale, daemon };
    let code = 0;
    let status = "ready";
    let next;
    if (!platform.ok || !node.ok) {
      code = 10;
      status = "environment unsupported";
      next = platform.ok ? void 0 : "use an Apple Silicon Mac";
    } else if (!runtime.ok) {
      code = 20;
      status = indexed ? "runtime not provisioned (keyword-only search available)" : "runtime not provisioned";
      next = "codeseekr setup";
    } else if (!index.ok) {
      code = 30;
      status = "nothing indexed";
      next = "codeseekr index <path>";
    } else if (!model.ok) {
      code = 50;
      status = "embedding model mismatch (keyword-only search available)";
      next = "codeseekr reset";
    } else if (!stale.ok) {
      code = 40;
      status = "index stale";
      next = "codeseekr reindex";
    }
    return { ok: code === 0, code, status, next, checks };
  }
  close() {
    this.embedder.close?.();
    this.store.close();
  }
};

// src/ui/progress.ts
var SPINNER = ["\u280B", "\u2819", "\u2839", "\u2838", "\u283C", "\u2834", "\u2826", "\u2827", "\u2807", "\u280F"];
var BAR_FILL = "\u2588";
var BAR_EMPTY = "\u2591";
var ESC = "\x1B[";
var c = {
  dim: (s) => `${ESC}2m${s}${ESC}0m`,
  bold: (s) => `${ESC}1m${s}${ESC}0m`,
  cyan: (s) => `${ESC}36m${s}${ESC}0m`,
  green: (s) => `${ESC}32m${s}${ESC}0m`,
  yellow: (s) => `${ESC}33m${s}${ESC}0m`,
  red: (s) => `${ESC}31m${s}${ESC}0m`
};
var RATE_WINDOW_MS = 15e3;
var IndexDashboard = class {
  constructor(opts) {
    this.opts = opts;
    this.tty = Boolean(this.out.isTTY);
  }
  opts;
  tty;
  out = process.stderr;
  painted = 0;
  // lines of the live block currently on screen
  frame = 0;
  timer;
  startedAt = 0;
  prog = null;
  peakRss = 0;
  rss = 0;
  // Throughput from a sliding window of real progress samples (only recorded
  // when the unit count actually advances, so idle ticks never skew the rate).
  // Units are files during phase 1 (structure) and chunks during phase 2
  // (embed); the window resets on a phase change so units never mix.
  samples = [];
  lastPhase = null;
  // Optional endpoint health, refreshed on a slow cadence (unused for local MLX).
  health = "checking";
  healthMs = 0;
  lastPingAt = 0;
  pinging = false;
  start() {
    this.startedAt = Date.now();
    if (this.opts.healthUrl) void this.ping();
    if (this.tty) {
      this.out.write(`${ESC}?25l`);
      process.once("exit", () => this.out.write(`${ESC}?25h`));
      this.timer = setInterval(() => this.tick(), 120);
      this.timer.unref?.();
    }
  }
  /** Feed an indexer progress event. */
  update = (p) => {
    this.prog = p;
    this.recordSample(p);
    if (!this.tty) this.plainTick();
  };
  /** Print a permanent line above the live block (e.g. a per-repo summary). */
  log(line) {
    if (!this.tty) {
      this.out.write(line + "\n");
      return;
    }
    if (this.painted > 0) this.out.write(`${ESC}${this.painted}A${ESC}0J`);
    this.painted = 0;
    this.out.write(line + "\n");
    this.render();
  }
  /** Tear down the live block, leaving logged lines intact. */
  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.tty) {
      if (this.painted > 0) this.out.write(`${ESC}${this.painted}A${ESC}0J`);
      this.painted = 0;
      this.out.write(`${ESC}?25h`);
    }
  }
  // ---- internals ----------------------------------------------------------
  tick() {
    this.frame = (this.frame + 1) % SPINNER.length;
    this.refreshResources();
    if (this.opts.healthUrl && Date.now() - this.lastPingAt > 5e3 && !this.pinging) {
      void this.ping();
    }
    this.render();
  }
  refreshResources() {
    this.rss = process.memoryUsage.rss();
    if (this.rss > this.peakRss) this.peakRss = this.rss;
  }
  /** Record a sample only when the unit count advanced; keep a recent window. */
  recordSample(p) {
    if (p.phase !== this.lastPhase) {
      this.samples = [];
      this.lastPhase = p.phase;
    }
    const cur = p.phase === "embed" ? p.chunksDone ?? 0 : p.filesDone;
    const last = this.samples[this.samples.length - 1];
    if (last && cur === last.files) return;
    this.samples.push({ t: Date.now(), files: cur });
    const cutoff = Date.now() - RATE_WINDOW_MS;
    while (this.samples.length > 2 && this.samples[0].t < cutoff) this.samples.shift();
  }
  /** Files/sec over the current window, or 0 if not yet measurable. */
  rate() {
    if (this.samples.length < 2) return 0;
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    const dt = (last.t - first.t) / 1e3;
    return dt > 0 ? (last.files - first.files) / dt : 0;
  }
  async ping() {
    if (!this.opts.healthUrl) return;
    this.pinging = true;
    this.lastPingAt = Date.now();
    const t0 = Date.now();
    try {
      const ctl = new AbortController();
      const to = setTimeout(() => ctl.abort(), 1500);
      const res = await fetch(this.opts.healthUrl, { signal: ctl.signal });
      clearTimeout(to);
      this.health = res.ok ? "up" : "down";
      this.healthMs = Date.now() - t0;
    } catch {
      this.health = "down";
      this.healthMs = 0;
    } finally {
      this.pinging = false;
    }
  }
  render() {
    if (!this.tty) return;
    const lines = this.build();
    let s = "";
    if (this.painted > 0) s += `${ESC}${this.painted}A`;
    s += lines.map((l) => `\r${ESC}2K${l}`).join("\n") + "\n";
    this.out.write(s);
    this.painted = lines.length;
  }
  build() {
    const cols = this.out.columns || 80;
    const p = this.prog;
    const embedding = p?.phase === "embed";
    const unit = embedding ? "chunks" : "files";
    const done = (embedding ? p?.chunksDone : p?.filesDone) ?? 0;
    const total = (embedding ? p?.chunksTotal : p?.filesTotal) ?? 0;
    const pct = total ? done / total : 0;
    const elapsed = (Date.now() - this.startedAt) / 1e3;
    const remaining = total - done;
    const rate = this.rate();
    const eta = rate > 0 && remaining > 0 ? remaining / rate : NaN;
    const spin = c.cyan(SPINNER[this.frame]);
    const endpoint = this.opts.healthUrl ? `${this.opts.endpoint} ${this.healthDot()}` : this.opts.endpoint;
    const phaseLabel = embedding ? "phase 2 \xB7 embedding" : "phase 1 \xB7 structure";
    const header = `${spin} ${c.bold(p?.repo ?? "\u2026")}  ${c.dim("\xB7")}  ${c.yellow(phaseLabel)}  ${c.dim("\xB7")}  ${this.opts.provider} ${c.cyan(this.opts.model)}  ${c.dim("\xB7")}  ${endpoint}`;
    const barW = clamp2(cols - 34, 12, 32);
    const filled = Math.round(pct * barW);
    const bar = c.cyan(BAR_FILL.repeat(filled)) + c.dim(BAR_EMPTY.repeat(barW - filled));
    const barLine = `  ${bar} ${c.bold(`${Math.round(pct * 100)}%`)}  ${c.dim(`${fmtNum(done)}/${fmtNum(total)} ${unit}`)}`;
    const rateLabel = rate > 0 ? `${fmtNum(Math.round(rate * 60))} ${unit}/min` : `\u2014 ${unit}/min`;
    const stats = `  ${c.bold(fmtNum(p?.chunks ?? 0))} chunks  ${c.dim("\xB7")}  ${rateLabel}  ${c.dim("\xB7")}  ETA ${fmtDur(eta)}  ${c.dim("\xB7")}  elapsed ${fmtDur(elapsed)}`;
    const res = `  ${c.dim("rss")} ${rssColor(this.rss)}  ${c.dim(`(peak ${fmtBytes(this.peakRss)})`)}  ${c.dim("\xB7")}  ${c.dim("heap")} ${fmtBytes(process.memoryUsage().heapUsed)}`;
    const file = clip(`  ${c.dim("\u203A")} ${p?.currentFile ?? ""}`, cols);
    return [header, barLine, stats, res, file];
  }
  healthDot() {
    if (this.health === "up") return `${c.green("\u25CF")} ${c.dim(`${this.healthMs}ms`)}`;
    if (this.health === "down") return `${c.red("\u25CF")} ${c.red("unreachable")}`;
    return `${c.yellow("\u25CC")} ${c.dim("checking")}`;
  }
  /** Off-TTY: emit a throttled single line so logs/CI stay readable. */
  lastPlainAt = 0;
  plainTick() {
    const now = Date.now();
    if (now - this.lastPlainAt < 2e3) return;
    this.lastPlainAt = now;
    const p = this.prog;
    const embedding = p.phase === "embed";
    const done = (embedding ? p.chunksDone : p.filesDone) ?? 0;
    const total = (embedding ? p.chunksTotal : p.filesTotal) ?? 0;
    const unit = embedding ? "chunks" : "files";
    const pct = total ? Math.round(done / total * 100) : 100;
    this.out.write(
      `  [${p.repo} \xB7 ${p.phase}] ${pct}% \u2014 ${done}/${total} ${unit}, ${p.chunks} chunks, rss ${fmtBytes(process.memoryUsage.rss())} \xB7 ${p.currentFile ?? ""}
`
    );
  }
};
function clamp2(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}
function fmtNum(n) {
  return n.toLocaleString("en-US");
}
function fmtBytes(b) {
  if (b >= 1 << 30) return `${(b / (1 << 30)).toFixed(2)} GB`;
  return `${Math.round(b / (1 << 20))} MB`;
}
function rssColor(b) {
  const s = fmtBytes(b);
  if (b >= 2 * (1 << 30)) return c.red(s);
  if (b >= 1 << 30) return c.yellow(s);
  return c.green(s);
}
function fmtDur(seconds) {
  if (!isFinite(seconds) || seconds < 0) return "--";
  if (seconds >= 36e4) return ">99h";
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor(s % 3600 / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m${String(sec).padStart(2, "0")}s`;
  return `${sec}s`;
}
function clip(s, cols) {
  return s.length > cols ? s.slice(0, Math.max(0, cols - 1)) + "\u2026" : s;
}

// src/format.ts
function formatFused(res) {
  if (res.files.length === 0) return `No results for "${res.query}".`;
  const head = [res.contract];
  if (res.degraded) head.push(`[degraded: ${res.degraded}] ${res.hint ?? ""}`);
  const sections = res.files.map((f) => {
    const lines = [`## ${f.repo}/${f.relPath}`];
    for (const b of f.blocks) {
      lines.push("");
      lines.push(
        `### ${b.symbol ?? "(top-level)"}  [${b.language} ${b.kind}]  lines ${b.startLine}-${b.endLine}`
      );
      lines.push(fence(b.body, b.language));
      if (b.truncated) lines.push(`   \u26A0 ${b.truncated.hint}`);
      lines.push(...formatBlockRefs(b));
    }
    return lines.join("\n");
  });
  return [head.join("\n"), ...sections].join("\n\n");
}
function formatBlockRefs(b) {
  const lines = [];
  if (b.callers.length > 0) {
    const total = b.callers.reduce((s, c2) => s + c2.count, 0);
    lines.push(
      `   called by (${total}): ` + b.callers.map((c2) => `${c2.callerNamePath ?? "<top-level>"} (${c2.relPath}:${c2.line}${c2.count > 1 ? ` \xD7${c2.count}` : ""})`).join(", ")
    );
  }
  if (b.symbol) {
    lines.push(
      b.coverage.covered ? `   covered by: ` + b.coverage.tests.map((t) => `${t.callerNamePath ?? "<top-level>"} (${t.relPath}:${t.line})`).join(", ") : `   no covering tests found`
    );
  }
  if (b.callees.length > 0) {
    lines.push(
      `   calls: ` + b.callees.map((c2) => c2.definition ? `${c2.name} (${c2.definition.relPath}:${c2.definition.startLine})` : `${c2.name} (external)`).join(", ")
    );
  }
  if (b.definitions.length > 0) {
    lines.push(
      `   also defined: ${b.definitions.map((d) => `${d.namePath} (${d.relPath}:${d.startLine})`).join(", ")}`
    );
  }
  return lines;
}
function fence(content, language) {
  return "```" + language + "\n" + content + "\n```";
}

// src/cli.ts
var program2 = new Command();
var { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
);
program2.name("codeseekr").description("Local-first semantic code search \u2014 AST chunks, hybrid BM25 + dense, sqlite-vec.").version(version).option("--data-dir <dir>", "directory for the index database").option("--model <id>", "MLX embedding model id (overrides config; must match the model the index was built with)");
function makeCodeseekr() {
  const opts = program2.opts();
  return new Codeseekr({
    ...opts.dataDir ? { dataDir: opts.dataDir } : {},
    ...opts.model ? { embedding: { model: opts.model } } : {}
  });
}
function makeDashboard(seekr) {
  const e = seekr.config.embedding;
  return new IndexDashboard({
    provider: "mlx",
    model: e.model,
    endpoint: "local \xB7 Apple Silicon"
  });
}
program2.command("setup").description("Provision the Python embedding runtime and warm up the model. Run once before indexing.").action(async () => {
  const seekr = makeCodeseekr();
  const cfg = seekr.config;
  try {
    console.log("Setting up codeseekr embedding runtime\u2026");
    const staleCleaned = seekr.killStaleDaemons();
    if (staleCleaned > 0) {
      console.log(`  \u2713 Stopped ${staleCleaned} stale daemon(s) for a different model.`);
    }
    if (seekr.runtimeReady()) {
      console.log("  \u2713 Python env already provisioned (mlx-embeddings importable).");
    } else {
      console.log("  Provisioning Python env (first run installs mlx-embeddings \u2014 may take a few minutes)\u2026");
      ensurePythonEnv({
        python: cfg.embedding.python,
        dataDir: cfg.dataDir,
        autoSetup: true,
        log: (m) => console.log(`  ${m}`)
      });
      if (!seekr.runtimeReady()) {
        fail("Python env provisioning finished but mlx_embeddings still cannot be imported.");
      }
      console.log("  \u2713 Python env ready.");
    }
    console.log(`  Loading model ${cfg.embedding.model} (first run downloads weights \u2014 can take several minutes)\u2026`);
    const dim = await seekr.embedder.dimensions();
    console.log(`  \u2713 Model loaded (${dim}-dim).`);
    console.log("Setup complete. You can now run `codeseekr index <path>`.");
  } catch (err) {
    fail(err.message);
  } finally {
    seekr.close();
  }
});
program2.command("index").description("Index one or more repositories. Incremental: only changed files are re-embedded, deleted files are pruned.").argument("[paths...]", "repo paths to index (default: current directory)").option("-n, --name <name>", "repo name (single path only; default: directory basename)").option("-f, --force", "re-chunk every file (embeddings reuse the embed cache)").option("--ignore-gitignore", "index files that would normally be excluded by .gitignore").option("--skip-ext <exts...>", "exclude these extensions (dot optional, e.g. .swift m); remembered for future index/reindex").option("--exclude <patterns...>", "exclude paths matching these gitignore-style patterns (e.g. docs 'spec/' '**/*.md'); remembered for future index/reindex").option("--structural-only", "phase 1 only: parse + BM25 + symbols, skip embedding (no model load)").option("--no-cache", "skip embed-cache lookups; fresh embeds overwrite suspect cache entries").action(async (paths, opts) => {
  const seekr = makeCodeseekr();
  const r = seekr.searchReadiness();
  if (r.code === 10) {
    process.exitCode = 10;
    console.error(`${r.status} \u2014 codeseekr requires an Apple Silicon Mac (darwin/arm64).`);
    seekr.close();
    return;
  }
  const runtimeMissing = !seekr.runtimeReady();
  if (runtimeMissing && !opts.structuralOnly) {
    console.error(
      "Embedding runtime not provisioned \u2014 indexing structure only (keyword search + symbols work now). Run `codeseekr setup`, then `codeseekr index` again to embed."
    );
  }
  const structuralOnly = Boolean(opts.structuralOnly) || runtimeMissing;
  const dash = makeDashboard(seekr);
  try {
    const targets = paths.length ? paths : [process.cwd()];
    if (opts.name && targets.length > 1) {
      fail("--name can only be used with a single path");
    }
    dash.start();
    for (const target of targets) {
      dash.log(`Indexing ${path10.resolve(target)} \u2026`);
      const r2 = await seekr.indexRepo(target, {
        name: opts.name,
        force: opts.force,
        ignoreGitignore: opts.ignoreGitignore,
        skipExts: normalizeExts(opts.skipExt),
        excludes: opts.exclude,
        embed: !structuralOnly,
        noCache: opts.cache === false,
        onProgress: phaseAwareProgress(dash)
      });
      dash.log(summaryLine(r2));
    }
  } catch (err) {
    dash.stop();
    fail(err.message);
  } finally {
    dash.stop();
    seekr.close();
    if (runtimeMissing && !opts.structuralOnly) process.exitCode = 20;
  }
});
program2.command("search").description("Graph-fused semantic search: symbol-complete bodies grouped by file, with callers, callees, and test coverage per hit.").argument("<query...>", "natural-language or keyword query").option("-k, --limit <n>", "number of results", (v) => parseInt(v, 10), 5).option("-r, --repo <names...>", "restrict to these repo names").option("-q, --query <text>", "additional query to fuse (repeatable)", (v, prev) => [...prev, v], []).option("-m, --mode <mode>", "retriever: hybrid (default) | semantic (dense only) | keyword (BM25 only, no model load)", "hybrid").option("--json", "output the fused bundle as JSON").option("--full", "no per-block line cap (default: bodies truncate at the configured cap with a continuation hint)").option("--debug", "emit raw ranked chunk objects including internal ranking fields (bypasses graph fusion)").option("--no-refresh", "skip the automatic incremental index refresh before searching").action(async (queryParts, opts) => {
  const seekr = makeCodeseekr();
  try {
    const mode = opts.mode;
    if (mode !== "hybrid" && mode !== "semantic" && mode !== "keyword") {
      fail(`invalid --mode "${opts.mode}" (expected: hybrid, semantic, or keyword)`);
    }
    const r = seekr.searchReadiness();
    if (r.code !== 0) {
      process.exitCode = r.code;
      if (opts.json || opts.debug) {
        console.log(JSON.stringify({ error: r.status, code: r.code, next: r.next ?? null }, null, 2));
      } else {
        console.log(r.next ? `${r.status} \u2014 run \`${r.next}\`` : r.status);
      }
      return;
    }
    if (opts.refresh !== false && seekr.config.search.autoRefresh) {
      await autoRefresh(seekr, mode !== "keyword" && seekr.runtimeReady(), opts.repo);
    }
    const primaryQuery = queryParts.join(" ");
    const extraQueries = opts.query ?? [];
    if (opts.debug) {
      const results = extraQueries.length ? await seekr.searchMulti([primaryQuery, ...extraQueries], { limit: opts.limit, repos: opts.repo, mode }) : await seekr.search(primaryQuery, { limit: opts.limit, repos: opts.repo, mode });
      console.log(JSON.stringify(results, null, 2));
      return;
    }
    const fused = await seekr.searchFused(primaryQuery, {
      limit: opts.limit,
      repos: opts.repo,
      mode,
      queries: extraQueries,
      ...opts.full ? { maxBlockLines: 0 } : {}
    });
    if (opts.json) {
      console.log(JSON.stringify(fused, (k, v) => k === "score" ? void 0 : v, 2));
    } else {
      console.log(formatFused(fused));
    }
  } catch (err) {
    fail(err.message);
  } finally {
    seekr.close();
  }
});
program2.command("similar").description("Search by example: the vector neighborhood of a snippet or file:lines range. Point --repo at another repo to find cross-platform twins.").argument("[target]", "file[:start-end] \u2014 path is cwd-relative, absolute, or repo-relative (omit with --text)").option("--text <snippet>", "inline snippet instead of a file target").option("-r, --repo <names...>", "restrict to these repo names (e.g. the other platform's repo)").option("-k, --limit <n>", "number of results", (v) => parseInt(v, 10), 5).option("--threshold <f>", "minimum cosine similarity 0..1", (v) => parseFloat(v), 0.5).option("--full", "full chunk bodies (default: a snippet)").option("--json", "output JSON").option("--no-refresh", "skip the automatic incremental index refresh before matching").action(async (target, opts) => {
  const seekr = makeCodeseekr();
  try {
    if (!target && !opts.text) fail("pass a file[:start-end] target or --text <snippet>");
    if (target && opts.text) fail("pass either a file target or --text, not both");
    const r = seekr.searchReadiness();
    if (r.code !== 0) {
      process.exitCode = r.code;
      if (opts.json) {
        console.log(JSON.stringify({ error: r.status, code: r.code, next: r.next ?? null }, null, 2));
      } else {
        console.log(r.next ? `${r.status} \u2014 run \`${r.next}\`` : r.status);
      }
      return;
    }
    if (opts.refresh !== false && seekr.config.search.autoRefresh) {
      await autoRefresh(seekr, seekr.runtimeReady(), opts.repo);
    }
    let input;
    if (opts.text) {
      input = { text: opts.text };
    } else {
      const t = seekr.resolveSimilarTarget(target);
      input = {
        text: t.text,
        ...t.relPath ? { source: { repoId: t.repoId, relPath: t.relPath, startLine: t.startLine ?? 1, endLine: t.endLine ?? Number.MAX_SAFE_INTEGER } } : {}
      };
    }
    if (!input.text.trim()) fail("the input snippet is empty");
    const hits = await seekr.similar(input, { limit: opts.limit, repos: opts.repo, threshold: opts.threshold });
    if (opts.json) {
      console.log(JSON.stringify(hits.map((h) => ({
        relPath: h.relPath,
        absPath: h.absPath,
        startLine: h.startLine,
        endLine: h.endLine,
        ...h.symbol ? { symbol: h.symbol } : {},
        kind: h.kind,
        language: h.language,
        repo: h.repoName,
        similarity: Number(h.similarity.toFixed(4)),
        content: opts.full ? h.content : h.content.split("\n").slice(0, 4).join("\n")
      })), null, 2));
    } else if (hits.length === 0) {
      console.log(`No similar code at similarity >= ${opts.threshold}.`);
    } else {
      for (const [i, h] of hits.entries()) {
        console.log(
          `${i + 1}. ${h.repoName}/${h.relPath}:${h.startLine}-${h.endLine}` + (h.symbol ? ` \u2014 ${h.symbol}` : "") + ` (similarity ${h.similarity.toFixed(3)})`
        );
        const previewLines = opts.full ? h.content.split("\n") : h.content.split("\n").slice(0, 6);
        console.log("```" + h.language + "\n" + previewLines.join("\n") + "\n```");
      }
    }
  } catch (err) {
    fail(err.message);
  } finally {
    seekr.close();
  }
});
program2.command("dupes").description("Near-duplicate and cross-repo twin report over the index; --diff flags added hunks that already exist (PR hook).").option("-r, --repo <names...>", "restrict to these repo names").option("--threshold <f>", "minimum cosine similarity 0..1 (default 0.88; 0.9 with --diff)", (v) => parseFloat(v)).option("-k, --limit <n>", "max pairs/matches", (v) => parseInt(v, 10), 50).option("--diff", "read a unified diff on stdin and flag added code that already exists in the index").option("--json", "output JSON").option("--no-refresh", "skip the automatic incremental index refresh before reporting").action(async (opts) => {
  const seekr = makeCodeseekr();
  try {
    const r = seekr.searchReadiness();
    if (r.code !== 0) {
      process.exitCode = r.code;
      if (opts.json) {
        console.log(JSON.stringify({ error: r.status, code: r.code, next: r.next ?? null }, null, 2));
      } else {
        console.log(r.next ? `${r.status} \u2014 run \`${r.next}\`` : r.status);
      }
      return;
    }
    if (opts.refresh !== false && seekr.config.search.autoRefresh) {
      await autoRefresh(seekr, seekr.runtimeReady(), opts.repo);
    }
    if (opts.diff) {
      const diffText = await readStdin();
      if (!diffText.trim()) fail("--diff expects a unified diff on stdin (e.g. `git diff main | codeseekr dupes --diff`)");
      const matches = await seekr.dupesForDiff(diffText, { repos: opts.repo, threshold: opts.threshold, limit: opts.limit });
      if (opts.json) {
        console.log(JSON.stringify(matches, null, 2));
      } else if (matches.length === 0) {
        console.log("No added hunks match existing indexed code.");
      } else {
        console.log(`${matches.length} added hunk(s) match existing code:`);
        for (const m of matches) {
          console.log(
            `  ${m.file}:${m.startLine}-${m.endLine} \u2248 ${m.existing.repo}/${m.existing.relPath}:${m.existing.startLine}-${m.existing.endLine}` + (m.existing.symbol ? ` ${m.existing.symbol}` : "") + ` (${m.existing.similarity.toFixed(3)})`
          );
        }
      }
      return;
    }
    const pairs = seekr.dupes({ repos: opts.repo, threshold: opts.threshold, limit: opts.limit });
    if (opts.json) {
      console.log(JSON.stringify(pairs, null, 2));
    } else if (pairs.length === 0) {
      console.log("No near-duplicate pairs above the threshold.");
    } else {
      for (const p of pairs) {
        console.log(
          `${p.kind === "twin" ? "\u2248 twin" : "\u2248 dupe"} (${p.similarity.toFixed(3)})  ${p.a.repo}/${p.a.relPath}:${p.a.startLine}${p.a.symbol ? ` ${p.a.symbol}` : ""}  <->  ${p.b.repo}/${p.b.relPath}:${p.b.startLine}${p.b.symbol ? ` ${p.b.symbol}` : ""}`
        );
      }
    }
  } catch (err) {
    fail(err.message);
  } finally {
    seekr.close();
  }
});
program2.command("reindex").description("Refresh all registered repositories. Incremental by default; only changed files are re-embedded.").option("-f, --force", "re-chunk every file (embeddings reuse the embed cache)").option("-r, --repo <names...>", "restrict to these repo names").option("--dry-run", "report changed/deleted file counts without re-embedding (no model load)").option("--json", "output JSON (for --dry-run)").option("--skip-ext <exts...>", "replace remembered extension filters; prunes any already-indexed files of those types (dot optional, e.g. .swift m)").option("--exclude <patterns...>", "replace remembered path-exclude patterns (gitignore-style); prunes any already-indexed files now excluded").option("--structural-only", "phase 1 only: parse + BM25 + symbols, skip embedding (no model load)").option("--no-cache", "skip embed-cache lookups; fresh embeds overwrite suspect cache entries").action(async (opts) => {
  const seekr = makeCodeseekr();
  const dash = makeDashboard(seekr);
  const runtimeMissing = !seekr.runtimeReady();
  try {
    const repos2 = seekr.listRepos();
    if (repos2.length === 0) {
      console.log("No repositories registered yet. Run `codeseekr index <path>` first.");
      return;
    }
    if (opts.dryRun) {
      const drift = seekr.checkStale({ repos: opts.repo });
      if (opts.json) {
        console.log(JSON.stringify(drift.map((d) => ({
          repo: d.repo.name,
          scanned: d.scanned,
          changed: d.changed,
          deleted: d.deleted,
          stale: d.changed + d.deleted > 0
        })), null, 2));
      } else {
        for (const d of drift) {
          const total = d.changed + d.deleted;
          console.log(
            total === 0 ? `\u2713 ${d.repo.name}: up to date (${d.scanned} files)` : `\u2022 ${d.repo.name}: ${d.changed} changed/new, ${d.deleted} deleted (${d.scanned} files)`
          );
        }
      }
      return;
    }
    if (runtimeMissing && !opts.structuralOnly) {
      console.error(
        "Embedding runtime not provisioned \u2014 reindexing structure only (keyword search + symbols stay fresh). Run `codeseekr setup`, then `codeseekr reindex` to embed."
      );
    }
    const structuralOnly = Boolean(opts.structuralOnly) || runtimeMissing;
    dash.start();
    const results = await seekr.reindexAll({
      force: opts.force,
      repos: opts.repo,
      skipExts: normalizeExts(opts.skipExt),
      excludes: opts.exclude,
      embed: !structuralOnly,
      noCache: opts.cache === false,
      onProgress: phaseAwareProgress(dash)
    });
    for (const r of results) dash.log(summaryLine(r));
    if (runtimeMissing && !opts.structuralOnly) process.exitCode = 20;
  } catch (err) {
    dash.stop();
    fail(err.message);
  } finally {
    dash.stop();
    seekr.close();
  }
});
var repos = program2.command("repos").description("Manage registered repositories.");
repos.command("list", { isDefault: true }).description("List registered repositories.").action(() => {
  const seekr = makeCodeseekr();
  try {
    const list = seekr.listRepos();
    if (list.length === 0) {
      console.log("No repositories registered.");
      return;
    }
    for (const r of list) console.log(`${r.name}	${r.path}`);
  } finally {
    seekr.close();
  }
});
repos.command("remove").description("Remove a repository and its chunks from the index.").argument("<nameOrPath>").action((nameOrPath) => {
  const seekr = makeCodeseekr();
  try {
    console.log(seekr.removeRepo(nameOrPath) ? `\u2713 removed ${nameOrPath}` : `not found: ${nameOrPath}`);
  } finally {
    seekr.close();
  }
});
program2.command("purge").description("Remove a repository and its data, or prune/clear the embed cache; reclaims disk space either way.").argument("[nameOrPath]", "repo name or path (omit with --cache)").option("--cache", "prune the embed cache with the configured limits instead of purging a repo").option("--all", "with --cache: clear the cache entirely instead of pruning").option("-y, --yes", "skip confirmation prompt").action(async (nameOrPath, opts) => {
  const seekr = makeCodeseekr();
  try {
    if (opts.all && !opts.cache) fail("--all requires --cache");
    if (opts.cache) {
      if (nameOrPath) fail("--cache does not take a repo argument");
      if (opts.all) {
        if (!opts.yes) {
          const ok = await confirm("Clear the entire embed cache? The next re-embed of anything pays full model cost. [y/N] ");
          if (!ok) {
            console.log("Aborted.");
            return;
          }
        }
        const removed = seekr.clearCache();
        seekr.store.vacuum();
        console.log(`\u2713 cleared embed cache (${removed.toLocaleString("en-US")} entries)`);
      } else {
        const { byAge, bySize } = seekr.pruneCache();
        seekr.store.vacuum();
        const { maxAgeDays } = seekr.config.embedding.cache;
        console.log(`\u2713 pruned embed cache: ${byAge} entries older than ${maxAgeDays}d, ${bySize} over the size budget`);
      }
      return;
    }
    if (!nameOrPath) fail("pass a repo name/path, or --cache to prune the embed cache");
    const repo = seekr.listRepos().find((r) => r.name === nameOrPath || r.path === nameOrPath);
    if (!repo) {
      console.error(`not found: ${nameOrPath}`);
      process.exitCode = 1;
      return;
    }
    if (!opts.yes) {
      const ok = await confirm(`Permanently remove "${repo.name}" (${repo.path}) from the index? [y/N] `);
      if (!ok) {
        console.log("Aborted.");
        return;
      }
    }
    seekr.removeRepo(nameOrPath);
    seekr.store.vacuum();
    console.log(`\u2713 purged ${repo.name}`);
  } finally {
    seekr.close();
  }
});
program2.command("reset").description("Erase the index database entirely (all repos, chunks, embeddings, and the embed cache). The Python runtime and downloaded models are kept. Re-index your projects afterwards.").option("-y, --yes", "skip confirmation prompt").action(async (opts) => {
  const cliOpts = program2.opts();
  const cfg = loadConfig({
    ...cliOpts.dataDir ? { dataDir: cliOpts.dataDir } : {},
    ...cliOpts.model ? { embedding: { model: cliOpts.model } } : {}
  });
  const db = dbPath(cfg);
  const targets = [db, `${db}-wal`, `${db}-shm`].filter((f) => fs9.existsSync(f));
  if (targets.length === 0) {
    console.log(`Nothing to erase; no index database at ${db}.`);
    return;
  }
  if (!opts.yes) {
    const ok = await confirm(
      `Erase the entire index at ${db}? All repos, chunks, embeddings, and the embed cache will be removed (the Python runtime and downloaded models are kept). [y/N] `
    );
    if (!ok) {
      console.log("Aborted.");
      return;
    }
  }
  for (const f of targets) fs9.unlinkSync(f);
  console.log(`\u2713 erased ${db}`);
  console.log("Next: `codeseekr index <path>` for each project you want searchable.");
});
program2.command("status").description("Show index statistics.").option("--json", "output a machine-readable snapshot").action((opts) => {
  const seekr = makeCodeseekr();
  try {
    if (opts.json) {
      console.log(JSON.stringify(seekr.statusReport(), null, 2));
      return;
    }
    const s = seekr.stats();
    console.log(`Repositories : ${s.repos}`);
    console.log(`Files        : ${s.files}`);
    console.log(`Chunks       : ${s.chunks}`);
    console.log(`Symbols      : ${s.symbols}`);
    console.log(`Embedding    : ${s.model ?? "(none yet)"}${s.dims ? ` (${s.dims}-dim)` : ""}`);
    if (s.pending > 0) console.log(`Pending embed: ${s.pending} chunk(s)`);
    console.log(`Search mode  : ${s.dims ? "hybrid" : "keyword-only"}`);
    console.log(`Embed cache  : ${s.cache.entries.toLocaleString("en-US")} entries (${Math.round(s.cache.bytes / (1 << 20))} MB)`);
    console.log(`Data dir     : ${seekr.config.dataDir}`);
  } finally {
    seekr.close();
  }
});
program2.command("doctor").description("Health check for agents: platform, runtime, index, staleness. Sets a meaningful exit code.").option("-r, --repo <names...>", "scope the staleness check to these repos").option("--json", "output the full diagnostic as JSON").action((opts) => {
  const seekr = makeCodeseekr();
  try {
    const d = seekr.doctor({ repos: opts.repo });
    if (opts.json) {
      console.log(JSON.stringify(d, null, 2));
    } else {
      const mark = (ok) => ok ? "\u2713" : "\u2717";
      console.log(`codeseekr doctor \u2014 ${d.status} (exit ${d.code})
`);
      console.log(`  ${mark(d.checks.platform.ok)} platform : ${d.checks.platform.detail}`);
      console.log(`  ${mark(d.checks.node.ok)} node     : ${d.checks.node.detail}`);
      console.log(`  ${mark(d.checks.python.ok)} python   : ${d.checks.python.detail}`);
      console.log(`  ${mark(d.checks.runtime.ok)} runtime  : ${d.checks.runtime.detail}`);
      console.log(`  ${mark(d.checks.index.ok)} index    : ${d.checks.index.detail}`);
      console.log(`  ${mark(d.checks.model.ok)} model    : ${d.checks.model.detail}`);
      console.log(`  ${mark(d.checks.stale.ok)} fresh    : ${d.checks.stale.detail}`);
      console.log(`  ${mark(d.checks.daemon.ok)} daemon   : ${d.checks.daemon.detail}`);
      if (d.next) console.log(`
  next: ${d.next}`);
    }
    process.exitCode = d.code;
  } finally {
    seekr.close();
  }
});
program2.command("outline").description("List all indexed chunks in a file \u2014 kind, symbol, and line range. Use to target a Read instead of fetching the full file.").argument("<relPath>", "file path relative to the repo root").option("-r, --repo <name>", "repo name or path (required when multiple repos are indexed)").option("--json", "output JSON").action((relPath, opts) => {
  const seekr = makeCodeseekr();
  try {
    const chunks = seekr.getFileChunks(opts.repo ?? "", relPath);
    if (chunks.length === 0) {
      console.log(opts.json ? "[]" : `No indexed chunks found for ${relPath}`);
      return;
    }
    if (opts.json) {
      console.log(JSON.stringify(chunks.map((c2) => ({
        startLine: c2.startLine,
        endLine: c2.endLine,
        kind: c2.kind,
        ...c2.symbol ? { symbol: c2.symbol } : {},
        language: c2.language
      })), null, 2));
    } else {
      for (const c2 of chunks) {
        const sym = c2.symbol ? `  ${c2.symbol}` : "";
        console.log(`${String(c2.startLine).padStart(5)}-${String(c2.endLine).padEnd(5)}  ${c2.kind}${sym}`);
      }
    }
  } finally {
    seekr.close();
  }
});
program2.command("callers").description("Who calls a symbol: its definitions plus grouped call sites. Structural \u2014 no model load.").argument("<name>", "callee name; dotted (Class.method) additionally filters the definitions shown").option("-r, --repo <names...>", "restrict to these repo names").option("--path <glob>", "only call sites in files matching this rel-path glob").option("-k, --limit <n>", "max caller groups", (v) => parseInt(v, 10), 20).option("--json", "output JSON").action((name, opts) => {
  const seekr = makeCodeseekr();
  try {
    if (exitIfNoStructuralData(seekr, opts.repo, Boolean(opts.json))) return;
    const report = seekr.callers(name, { repos: opts.repo, pathGlob: opts.path, limit: opts.limit });
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            callee: report.callee,
            definitions: report.definitions.map(toJsonSymbol),
            callers: report.callers.map((c2) => ({
              callerNamePath: c2.callerNamePath,
              relPath: c2.relPath,
              absPath: c2.absPath,
              line: c2.line,
              count: c2.count,
              repo: c2.repoName
            }))
          },
          null,
          2
        )
      );
      return;
    }
    if (report.definitions.length === 0 && report.callers.length === 0) {
      console.log(`No definitions or call sites found for "${name}".`);
      return;
    }
    if (report.definitions.length > 0) {
      console.log(`Definitions of ${report.callee}:`);
      for (const d of report.definitions) {
        console.log(`  ${d.namePath}  ${d.repoName}/${d.relPath}:${d.startLine}${d.signature ? `  \u2014 ${d.signature}` : ""}`);
      }
    }
    if (report.callers.length > 0) {
      console.log(`Called by (${report.callers.length} group(s)):`);
      for (const c2 of report.callers) {
        console.log(`  ${c2.callerNamePath ?? "<top-level>"}  ${c2.repoName}/${c2.relPath}:${c2.line}${c2.count > 1 ? `  \xD7${c2.count}` : ""}`);
      }
    }
  } finally {
    seekr.close();
  }
});
program2.command("graph").description("Transitive caller graph: who calls a symbol, and who calls those callers. Structural \u2014 no model load.").argument("<name>", "callee name; dotted (Class.method) additionally filters the definitions shown").option("-r, --repo <names...>", "restrict to these repo names").option("-d, --depth <n>", "caller hops to expand (1-4)", (v) => parseInt(v, 10), 2).option("--per-node <n>", "max caller groups expanded per node", (v) => parseInt(v, 10), 5).option("--max-nodes <n>", "whole-graph node budget", (v) => parseInt(v, 10), 50).option("--json", "output JSON").action((name, opts) => {
  const seekr = makeCodeseekr();
  try {
    if (exitIfNoStructuralData(seekr, opts.repo, Boolean(opts.json))) return;
    const g = seekr.graph(name, { repos: opts.repo, depth: opts.depth, perNode: opts.perNode, maxNodes: opts.maxNodes });
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            callee: g.callee,
            definitions: g.definitions.map(toJsonSymbol),
            roots: g.roots,
            nodes: g.nodes,
            truncated: g.truncated
          },
          null,
          2
        )
      );
      return;
    }
    if (g.definitions.length === 0 && g.roots.length === 0) {
      console.log(`No definitions or call sites found for "${name}".`);
      return;
    }
    if (g.definitions.length > 0) {
      console.log(`Definitions of ${g.callee}:`);
      for (const d of g.definitions) {
        console.log(`  ${d.namePath}  ${d.repoName}/${d.relPath}:${d.startLine}${d.signature ? `  \u2014 ${d.signature}` : ""}`);
      }
    }
    if (g.roots.length > 0) {
      console.log(`Callers (depth ${opts.depth}, ${g.nodes} node(s)${g.truncated ? ", truncated" : ""}):`);
      printGraphNodes(g.roots, 1);
    }
  } finally {
    seekr.close();
  }
});
program2.command("link").description("Symlink the codeseekr launcher into a writable PATH directory so `codeseekr` resolves without the full $CS resolver script.").action(() => {
  const launcher = path10.join(os2.homedir(), ".codeseekr/bin/codeseekr");
  if (!fs9.existsSync(launcher)) {
    console.error("Launcher not found at ~/.codeseekr/bin/codeseekr \u2014 reinstall the plugin or run the SessionStart hook first.");
    process.exitCode = 1;
    return;
  }
  const pathDirs = (process.env.PATH ?? "").split(":");
  const candidates = [
    path10.join(os2.homedir(), ".local/bin"),
    path10.join(os2.homedir(), "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin"
  ];
  for (const dir of candidates) {
    if (!pathDirs.includes(dir)) continue;
    try {
      fs9.accessSync(dir, fs9.constants.W_OK);
    } catch {
      continue;
    }
    const dest = path10.join(dir, "codeseekr");
    try {
      fs9.unlinkSync(dest);
    } catch {
    }
    fs9.symlinkSync(launcher, dest);
    console.log(`\u2713 linked ${dest} \u2192 ${launcher}`);
    return;
  }
  console.log(`\u2713 launcher at ${launcher} (add ~/.codeseekr/bin to PATH if \`codeseekr\` is still not found)`);
});
program2.parseAsync(process.argv);
async function autoRefresh(seekr, embed, repos2) {
  let announced = false;
  const { results, errors } = await seekr.refreshIndex({
    repos: repos2,
    embed,
    onProgress: (p) => {
      if (!announced && p.phase === "embed" && (p.chunksTotal ?? 0) > 0) {
        announced = true;
        console.error(`index refresh: embedding ${p.chunksTotal} changed chunk(s)\u2026`);
      }
    }
  });
  const changed = results.reduce((n, r) => n + r.filesChanged + r.filesDeleted, 0);
  if (changed > 0) {
    const embedded = results.reduce((n, r) => n + r.chunksEmbedded, 0);
    const pending = results.reduce((n, r) => n + r.chunksPending, 0);
    console.error(
      `index refreshed: ${changed} file(s) updated` + (embedded > 0 ? `, ${embedded} chunk(s) embedded` : "") + (pending > 0 ? `, ${pending} pending (keyword-searchable)` : "")
    );
  }
  for (const e of errors) console.error(`index refresh skipped ${e.repo}: ${e.error}`);
}
function summaryLine(r) {
  const embed = r.chunksPending > 0 ? `embedded ${r.chunksEmbedded}, ${r.chunksPending} pending` : r.chunksEmbedded > 0 ? `embedded ${r.chunksEmbedded}${r.fromCache > 0 ? ` (${r.fromCache} cached)` : ""}` : "up to date";
  return `\u2713 ${r.repo.name}: ${r.chunks} chunks, ${r.symbols} symbols from ${r.filesChanged} changed file(s) (${r.filesScanned} scanned, ${r.filesDeleted} pruned, ${r.skipped} skipped) \u2014 ${embed}`;
}
function phaseAwareProgress(dash) {
  let structure = { chunks: 0, symbols: 0 };
  let announced = false;
  return (p) => {
    if (p.phase === "structure") {
      structure = { chunks: p.chunks, symbols: p.symbols ?? 0 };
      announced = false;
    }
    if (p.phase === "embed" && !announced) {
      announced = true;
      dash.log(
        `  searchable now (keyword) \u2014 ${structure.chunks} chunks, ${structure.symbols} symbols; embedding ${p.chunksTotal ?? 0} pending\u2026`
      );
    }
    dash.update(p);
  };
}
function exitIfNoStructuralData(seekr, repoNames, json) {
  if (seekr.hasStructuralData(repoNames)) return false;
  process.exitCode = 30;
  const payload = { error: "structural data missing", code: 30, next: "codeseekr reindex" };
  if (json) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log("structural data missing \u2014 run `codeseekr reindex`");
  }
  console.error("No symbols indexed for the targeted repos (index predates structural extraction). Run `codeseekr reindex`.");
  return true;
}
function printGraphNodes(nodes, indent) {
  const pad = "  ".repeat(indent);
  for (const n of nodes) {
    const marker = n.stop === "ambiguous" ? `  [ambiguous: ${n.definitions} defs, not expanded]` : n.stop === "repeat" ? "  [repeat]" : n.stop === "depth" ? "  [\u2026]" : n.stop === "budget" ? "  [budget]" : "";
    console.log(
      `${pad}${n.callerNamePath ?? "<top-level>"}  ${n.repoName}/${n.relPath}:${n.line}${n.count > 1 ? `  \xD7${n.count}` : ""}${marker}`
    );
    if (n.children.length > 0) printGraphNodes(n.children, indent + 1);
    if (n.truncated) console.log(`${pad}  \u2026more caller groups (raise --per-node)`);
  }
}
function toJsonSymbol(s) {
  return {
    relPath: s.relPath,
    absPath: s.absPath,
    startLine: s.startLine,
    endLine: s.endLine,
    kind: s.kind,
    language: s.language,
    name: s.name,
    namePath: s.namePath,
    ...s.signature ? { signature: s.signature } : {},
    repo: s.repoName
  };
}
function fail(message) {
  console.error(`Error: ${message}`);
  process.exit(1);
}
async function readStdin() {
  const chunks = [];
  for await (const c2 of process.stdin) chunks.push(c2);
  return Buffer.concat(chunks).toString("utf8");
}
async function confirm(question) {
  const { createInterface: createInterface3 } = await import("node:readline");
  const rl = createInterface3({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((resolve) => rl.question(question, resolve));
  rl.close();
  return answer.trim().toLowerCase() === "y";
}
function normalizeExts(raw) {
  if (!raw || raw.length === 0) return void 0;
  return new Set(raw.map((e) => e.startsWith(".") ? e.toLowerCase() : `.${e.toLowerCase()}`));
}
