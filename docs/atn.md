# Listing on addons.thunderbird.net

Deutsch: [atn.de.md](atn.de.md)

UniBird cannot be listed on addons.thunderbird.net (ATN). On 4 December 2026 the Thunderbird team made its pause on reviews of add-ons with Experiment APIs permanent: "New add-ons that use Experiment APIs will no longer be accepted on ATN. Existing add-ons may not add new Experiment APIs." (Thunderbird add-ons mailing list, thread "Temporary Pause on New Experiment API Add-on Reviews" on thunderbird.topicbox.com). UniBird needs its Experiment; a test of Thunderbird's `proxy` API without one is summed up in the README under "Thunderbird's block of Experiments".

UniBird therefore stays on the GitHub release page, and Thunderbird updates it from there through `update_url` in the manifest. `npm run lint` runs ATN's linter and lets exactly one finding pass, the rule `update-url` for that address.
