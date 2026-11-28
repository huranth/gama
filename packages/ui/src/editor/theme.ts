// THEME -----------------------------------------------------------------------

import type { SelectListTheme } from "../view/select-list.ts";

// editor theme

export interface EditorTheme {
	borderColor: (str: string) => string;
	selectList: SelectListTheme;
}
