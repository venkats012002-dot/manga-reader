// Google sign-in for the manga reader (Google Cloud project "Manga Reader").
// The client ID is a public identifier, not a secret. Only the test user on the project's consent
// screen can sign in. Folder links aren't kept here: each device saves its own (shelf → Folders,
// or a #setup=<id>,<id> link).
window.MR_CONFIG = {
  clientId: '93288422939-na5rphoc61rlc5tlme58mh8o08r63oho.apps.googleusercontent.com',
  scope: 'https://www.googleapis.com/auth/drive.readonly',
  folders: [],
};
