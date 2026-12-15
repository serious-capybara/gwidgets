import Soup from 'gi://Soup?version=3.0';

let sharedSession = null;

export function getSharedHttpSession() {
	if (!sharedSession) {
		sharedSession = new Soup.Session({
			timeout: 15,
			idle_timeout: 15,
		});
	}
	return sharedSession;
}

export function cleanupHttpSession() {
	if (!sharedSession) return;
	sharedSession.abort();
	sharedSession = null;
}
