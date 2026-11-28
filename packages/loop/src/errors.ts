// ERRORS ----------------------------------------------------------------------

export function agentBusy(): Error {
	return new Error("Agent is busy");
}

// no messages

export function noMessages(): Error {
	return new Error("No messages");
}

// invalid role

export function invalidMessageRole(): Error {
	return new Error("Invalid message role");
}

// no run

export function noActiveRun(): Error {
	return new Error("No active run");
}

// no stream

export function noStreamFunction(): Error {
	return new Error("No stream function");
}
