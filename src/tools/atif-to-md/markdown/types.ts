import { hostTimeZone } from "../../../commons/trajectory/format.js";

export interface MarkdownOptions {
  timeZone: string;
  includeTools: boolean;
  includeThinking: boolean;
  branches: boolean;
  deeplinks: boolean;
  mediaBaseDir?: string;
  outputBaseDir?: string;
}

export const DEFAULT_MARKDOWN_OPTIONS: MarkdownOptions = {
  timeZone: hostTimeZone(),
  includeTools: false,
  includeThinking: false,
  branches: true,
  deeplinks: true,
};
