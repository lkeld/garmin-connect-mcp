# Research notes

- **Garmin APIs.** Garmin's official Connect Developer Program (Health, Activity, Training APIs and the newer Personal API) covers only part of what the Garmin Connect app does. This project uses the same private API as the Connect app and web site, mapped from maintained open-source clients (python-garminconnect, gccli, Taxuspt/garmin_mcp, garminconnect-js) and Garmin's public web-app JavaScript. It can change without notice.
- **Sign-in.** Current Garmin clients use SSO → service ticket → DI OAuth2 (`diauth.garmin.com`) bearer tokens with refresh. Garmin's mobile sign-in page runs in "thick client" mode for the iOS client ID and hands the ticket to the native app through `GMNEventHandler`, which the desktop apps use.
- **Terms.** Using a private API for your own account is a personal choice; this project is unofficial and does not grant any Garmin rights. Do not run it as a service for other people.
- **Detailed notes:** workouts in `docs/WORKOUTS.md`; AI-app configuration in `docs/AI_APPS.md`.
