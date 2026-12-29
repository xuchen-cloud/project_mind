import { useLayoutTheme } from "../layout/useLayoutTheme";
import { useModernLayout } from "../../state/layout-mode";
import { VoiceCaptionWindow } from "./VoiceCaptionWindow";

/** The caption webview owns its document theme independently of the main app. */
export function VoiceCaptionApp() {
  useLayoutTheme(useModernLayout());
  return <VoiceCaptionWindow />;
}
