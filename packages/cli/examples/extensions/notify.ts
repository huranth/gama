// NOTIFY ----------------------------------------------------------------------

import type { ExtensionAPI } from "@huranth/gama-harness";

// toast script

function windowsToastScript(title: string, body: string): string {
	const type = "Windows.UI.Notifications";
	const mgr =
		`[${type}.ToastNotificationManager, ${type}, ContentType = ` +
		`WindowsRuntime]`;
	const template = `[${type}.ToastTemplateType]::ToastText01`;
	const toast = `[${type}.ToastNotification]::new($xml)`;
	return [
		`${mgr} > $null`,
		`$xml = ` +
			`[${type}.ToastNotificationManager]::GetTemplateContent(${template})`,
		`$xml.GetElementsByTagName('text')[0].AppendChild($xml.CreateTextNode('${body}')) ` +
			`> $null`,
		`[${type}.ToastNotificationManager]::CreateToastNotifier('${title}').Show(${toast})`,
	].join("; ");
}

// notify osc777

function notifyOSC777(title: string, body: string): void {
	process.stdout.write(`\x1b]777;notify;${title};${body}\x07`);
}

// notify osc99

function notifyOSC99(title: string, body: string): void {
	process.stdout.write(`\x1b]99;i=1:d=0;${title}\x1b\\`);
	process.stdout.write(`\x1b]99;i=1:p=body;${body}\x1b\\`);
}

// notify windows

function notifyWindows(title: string, body: string): void {
	const { execFile } = require("child_process");
	execFile("powershell.exe", [
		"-NoProfile",
		"-Command",
		windowsToastScript(title, body),
	]);
}

// notify

function notify(title: string, body: string): void {
	if (process.env.WT_SESSION) {
		notifyWindows(title, body);
	} else if (process.env.KITTY_WINDOW_ID) {
		notifyOSC99(title, body);
	} else {
		notifyOSC777(title, body);
	}
}

export default function (gama: ExtensionAPI) {
	gama.on("agent_settled", async () => {
		notify("Gama", "Ready for input");
	});
}
