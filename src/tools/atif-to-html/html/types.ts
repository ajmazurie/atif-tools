import { hostTimeZone } from "../../../commons/trajectory/format.js";

export interface HtmlOptions {
  timeZone: string;
  includeTools: boolean;
  includeThinking: boolean;
  branches: boolean;
  deeplinks: boolean;
  mediaBaseDir?: string;
  outputBaseDir?: string;
}

export const DEFAULT_HTML_OPTIONS: HtmlOptions = {
  timeZone: hostTimeZone(),
  includeTools: false,
  includeThinking: false,
  branches: true,
  deeplinks: true,
};
