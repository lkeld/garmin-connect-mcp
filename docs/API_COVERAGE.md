# Garmin Connect operation catalog

Generated from `src/garmin/catalog.ts` by `scripts/generate-coverage.ts`. AI apps reach every operation through `garmin_find_operations`, `garmin_describe_operation` and `garmin_read` / `garmin_write` / `garmin_delete` / `garmin_download`; the most common tasks also have dedicated tools.

**772 operations** — 497 read, 228 write, 47 delete; 61 with multi-request or body-shaping logic ("composite"). Verification: `yes` = observed working by the reference library, `web-app` = taken from Garmin's own Connect web app code, `not-documented`/`no` = implemented from source without a recorded live check. Garmin's private API can change, and some features need a compatible device or Garmin Connect+.

Sources: cyberjunky/python-garminconnect (MIT), bpauli/gccli, Taxuspt/garmin_mcp, DynamicsNinja/garminconnect-js and the Garmin Connect web app 5.31 (public JavaScript).

## profile (46)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `get_user_timezone` | Get user timezone | read | GET | `/userprofile-service/userprofile/personal-information/{displayName}` | yes |
| `get_user_profile` | Get user settings | read | GET | `/userprofile-service/userprofile/user-settings` | not-documented |
| `get_userprofile_settings` | Get profile preferences | read | GET | `/userprofile-service/userprofile/settings` | not-documented |
| `update_user_settings` ★ | Update user settings | write | PUT | `/userprofile-service/userprofile/user-settings` | yes |
| `set_primary_training_device` ★ | Set primary training device | write | PUT | `/userprofile-service/userprofile/user-settings/primary-training-device` | yes |
| `request_reload` ★ | Request wellness reload | write | POST | `/wellness-service/wellness/epoch/request/{date}` | not-documented |
| `get_personal_information` | Get personal information | read | GET | `/userprofile-service/userprofile/personal-information/{displayName}` | yes |
| `get_user_profile_base` | Get base profile | read | GET | `/userprofile-service/userprofile/userProfileBase` | yes |
| `get_privacy_settings` | Get privacy settings | read | GET | `/privacysettings-service/privacy-settings` | yes |
| `get_usage_indicators` | Get supported feature indicators | read | GET | `/web-gateway/snapshot/usageIndicators` | yes |
| `get_social_profile` | Get my social profile | read | GET | `/userprofile-service/socialProfile` | not-documented |
| `update_social_profile` | Edit public profile | write | PUT | `/userprofile-service/socialProfile/v2` | web-app |
| `get_profile_privacy` | Get profile visibility | read | GET | `/userprofile-service/socialProfile/privacy/{displayName}` | not-documented |
| `update_profile_privacy` | Set profile visibility | write | PUT | `/userprofile-service/socialProfile/privacy/{displayName}` | web-app |
| `get_profile_field_privacy` | Get per-field profile visibility | read | GET | `/userprofile-service/socialProfile/v2/userInfoPrivacies/{displayName}` | web-app |
| `update_profile_field_privacy` | Set per-field profile visibility | write | PUT | `/userprofile-service/socialProfile/v2/userInfoPrivacies/{displayName}` | web-app |
| `set_badge_privacy` | Set badge visibility | write | PUT | `/userprofile-service/socialProfile/privacy/badge/{displayName}` | not-documented |
| `update_privacy_settings` | Update privacy settings | write | PUT | `/privacysettings-service/privacy-settings` | not-documented |
| `update_display_preferences` | Update units and display preferences | write | PUT | `/userprofile-service/userprofile/settings` | web-app |
| `get_optional_feature` | Get optional feature setting | read | GET | `/userprofile-service/userprofile/optional-feature/{feature}` | not-documented |
| `set_optional_feature` | Turn an optional feature on or off | write | PUT | `/userprofile-service/userprofile/optional-feature/{feature}/{optStatus}` | web-app |
| `get_feature_consent` | Get data-consent status | read | GET | `/gdprconsent-service/feature/{feature}` | not-documented |
| `get_feature_consents` | List data-consent statuses | read | GET | `/gdprconsent-service/feature/all` | web-app |
| `opt_in_feature_consent` | Grant data consent for a feature | write | POST | `/gdprconsent-service/feature/optin/{feature}` | web-app |
| `opt_out_feature_consent` | Withdraw data consent for a feature | write | POST | `/gdprconsent-service/feature/optout/{feature}` | web-app |
| `grant_consent` | Grant a consent version | write | POST | `/gdprconsent-service/consent/grant` | web-app |
| `get_notification_preferences` | Get notification settings | read | GET | `/notification-service/preference/userPreference` | yes |
| `update_notification_preferences` | Update notification settings | write | PUT | `/notification-service/preference/userPreference` | not-documented |
| `get_user_preference` | Get app preference | read | GET | `/userpreference-service/{preferenceKey}` | web-app |
| `set_user_preference` | Set app preference | write | PUT | `/userpreference-service/{preferenceKey}` | web-app |
| `get_dashboard_layout` | Get home dashboard layout | read | GET | `/userfocus-service/dashboard` | not-documented |
| `update_dashboard_layout` | Update home dashboard layout | write | PUT | `/userfocus-service/dashboard` | web-app |
| `get_dashboard_available_stats` | List dashboard stat choices | read | GET | `/userfocus-service/dashboard/availablePrimaryStats` | not-documented |
| `get_dashboard_available_secondary_stats` | List secondary dashboard stats | read | GET | `/userfocus-service/dashboard/availableSecondaryStats` | web-app |
| `get_dashboard_available_essentials` | List essential dashboard stats | read | GET | `/userfocus-service/dashboard/availableEssentialsStats` | web-app |
| `get_user_focus` | Get my focus | read | GET | `/userfocus-service/focus` | not-documented |
| `update_user_focus` | Set my focus | write | PUT | `/userfocus-service/focus` | web-app |
| `get_suggested_focuses` | Get suggested focuses | read | GET | `/userfocus-service/focus/suggestedFocuses` | not-documented |
| `set_suggested_focuses` | Save suggested focuses | write | POST | `/userfocus-service/focus/suggestedFocuses` | web-app |
| `get_privacy_zones` | List privacy zones | read | GET | `/privacyzone-service/privacyZones` | yes |
| `create_privacy_zone` | Add privacy zone | write | POST | `/privacyzone-service/privacyZones` | not-documented |
| `update_privacy_zone` | Edit privacy zone | write | PUT | `/privacyzone-service/privacyZones/{privacyZoneId}` | web-app |
| `delete_privacy_zone` | Delete privacy zone | delete | DELETE | `/privacyzone-service/privacyZones/{privacyZoneId}` | not-documented |
| `get_personal_api_keys` | List Personal API keys | read | GET | `/personalapitoken-service/personal-api/personal-api-key` | web-app |
| `get_personal_api_key_permissions` | List Personal API key permissions | read | GET | `/personalapitoken-service/personal-api/personal-api-key-permissions` | web-app |
| `revoke_personal_api_key` | Revoke Personal API key | delete | DELETE | `/personalapitoken-service/personal-api/personal-api-key/{keyId}` | web-app |

## social (101)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `get_connections` | List connections | read | GET | `/connection-service/connection/v2/connections/pagination` | yes |
| `get_connection_requests` | List incoming connection requests | read | GET | `/connection-service/connection/pending` | yes |
| `get_connection_count` | Count connections | read | GET | `/connection-service/connection/connections/count` | web-app |
| `get_connection_status` | Get connection status with a user | read | GET | `/connection-service/connection/status/{userDisplayName}` | web-app |
| `get_connection_profile` | Get a connection's profile | read | GET | `/connection-service/connection/v2/profile/{userDisplayName}` | web-app |
| `get_connection_profile_status` | Get relationship with a user | read | GET | `/userprofile-service/connection/profileStatus/{userDisplayName}` | not-documented |
| `send_connection_request` | Send connection request | write | PUT | `/connection-service/connection/request/{userDisplayName}` | web-app |
| `accept_connection_request` | Accept connection request | write | PUT | `/connection-service/connection/accept/{connectionRequestId}` | web-app |
| `decline_connection_request` | Decline connection request | write | PUT | `/userprofile-service/connection/decline/{connectionRequestId}` | web-app |
| `cancel_connection_request` | Cancel sent connection request | write | DELETE | `/userprofile-service/connection/connectionRequest/{connectionRequestId}` | web-app |
| `remove_connection` | Remove connection | write | DELETE | `/connection-service/connection/{userDisplayName}` | web-app |
| `get_muted_connections` | List muted connections | read | GET | `/connection-service/muteuser` | web-app |
| `mute_connection` | Mute connection | write | POST | `/connection-service/muteuser/{userDisplayName}` | web-app |
| `unmute_connection` | Unmute connection | write | DELETE | `/connection-service/muteuser/{userDisplayName}` | web-app |
| `get_followers` | List followers | read | GET | `/follower-service/follow/followers/{displayName}` | yes |
| `get_following` | List people you follow | read | GET | `/follower-service/follow/followings/{displayName}` | yes |
| `get_following_count` | Count people you follow | read | GET | `/follower-service/follow/followings/count` | not-documented |
| `get_mutual_follows` | List mutual follows | read | GET | `/follower-service/follow/mutuals` | not-documented |
| `search_followers` | Search followers | read | GET | `/follower-service/follow/searchFollowers/{displayName}` | web-app |
| `search_following` | Search people you follow | read | GET | `/follower-service/follow/searchFollowings/{displayName}` | web-app |
| `get_follow_users` | Look up users by ID | read | GET | `/follower-service/follow/users` | web-app |
| `get_follow_status` | Get follow status with a user | read | GET | `/follower-service/follow/{userDisplayName}/profileStatus` | not-documented |
| `follow_user` | Follow user | write | POST | `/follower-service/follow/followings/{userDisplayName}` | not-documented |
| `unfollow_user` | Unfollow user | write | DELETE | `/follower-service/follow/followings/{userDisplayName}` | not-documented |
| `remove_follower` | Remove follower | write | DELETE | `/follower-service/follow/followers/{userDisplayName}` | not-documented |
| `get_follow_requests` | List follow requests | read | GET | `/follower-service/follow/pending` | yes |
| `accept_follow_request` | Accept follow request | write | PUT | `/follower-service/follow/requests/{followRequestId}/accept` | not-documented |
| `decline_follow_request` | Decline follow request | write | PUT | `/follower-service/follow/requests/{followRequestId}/decline` | not-documented |
| `accept_and_follow_back` | Accept follow request and follow back | write | POST | `/follower-service/follow/mutuals/accept/{followRequestId}` | web-app |
| `withdraw_follow_request` | Withdraw follow request | write | DELETE | `/follower-service/follow/requests/{followRequestId}` | web-app |
| `get_favorite_people` | List favorite people | read | GET | `/follower-service/follow/favorites` | web-app |
| `add_favorite_person` | Mark person as favorite | write | PUT | `/follower-service/follow/{userDisplayName}/favorite` | web-app |
| `remove_favorite_person` | Unmark favorite person | write | DELETE | `/follower-service/follow/{userDisplayName}/favorite` | web-app |
| `get_muted_users` | List muted people | read | GET | `/follower-service/muteuser` | yes |
| `mute_user` | Mute person | write | POST | `/follower-service/muteuser/{userDisplayName}` | not-documented |
| `unmute_user` | Unmute person | write | DELETE | `/follower-service/muteuser/{userDisplayName}` | not-documented |
| `get_blocked_users` | List blocked people | read | GET | `/userblock-service/blockuser` | not-documented |
| `block_user` | Block person | write | POST | `/userblock-service/blockuser/{userDisplayName}` | not-documented |
| `unblock_user` | Unblock person | write | DELETE | `/userblock-service/blockuser/{userDisplayName}` | not-documented |
| `search_users` | Search people | read | POST | `/usersearch-service/search/v3` | not-documented |
| `get_follow_suggestions` | Get people suggestions | read | POST | `/usersearch-service/following/suggestions/pagination` | web-app |
| `get_user_social_profile` | Get someone's profile | read | GET | `/userprofile-service/socialProfile/{userDisplayName}` | not-documented |
| `get_newsfeed` | Get newsfeed | read | GET | `/web-gateway/newsfeed/v3` | yes |
| `get_newsfeed_item` | Get newsfeed card | read | GET | `/web-gateway/newsfeed/{activityId}` | web-app |
| `get_newsfeed_status` | Check for new feed items | read | GET | `/activitylist-service/activities/v2/newsfeed/status` | not-documented |
| `get_activity_conversation` | Get activity comment summary | read | GET | `/conversation-service/conversation/ACTIVITY/{activityId}` | not-documented |
| `start_activity_conversation` | Start activity conversation | write | POST | `/conversation-service/conversation/ACTIVITY/{activityId}` | web-app |
| `get_activity_comments` | Read activity comments | read | GET | `/conversation-service/conversation/comments/ACTIVITY/{activityId}` | not-documented |
| `add_activity_comment` | Comment on activity | write | POST | `/conversation-service/conversation/comment/ACTIVITY/{activityId}/null` | not-documented |
| `edit_comment` | Edit comment | write | PUT | `/conversation-service/conversation/comment/{conversationUuid}/{commentUuid}` | not-documented |
| `delete_comment` | Delete comment | delete | DELETE | `/conversation-service/conversation/comment/{conversationUuid}/{commentUuid}/0` | not-documented |
| `get_activity_likes` | List activity likes | read | GET | `/conversation-service/conversation/likes/ACTIVITY/{activityId}` | not-documented |
| `like_activity` | Like activity | write | POST | `/conversation-service/conversation/like/ACTIVITY/{activityId}` | not-documented |
| `unlike_activity` | Unlike activity | write | DELETE | `/conversation-service/conversation/like/{conversationUuid}/0` | not-documented |
| `get_comment_likes` | List comment likes | read | GET | `/conversation-service/conversation/comment/likes/{commentUuid}` | not-documented |
| `like_comment` | Like comment | write | POST | `/conversation-service/conversation/comment/like/{commentUuid}` | not-documented |
| `unlike_comment` | Unlike comment | write | DELETE | `/conversation-service/conversation/comment/like/{commentUuid}/0` | not-documented |
| `get_groups` | List my groups | read | GET | `/group-service/groups/{displayName}` | yes |
| `search_groups` | Search groups | read | POST | `/group-service/keyword` | not-documented |
| `get_group` | Get group | read | GET | `/group-service/group/{groupId}` | yes |
| `get_group_members` | List group members | read | GET | `/group-service/group/{groupId}/members` | not-documented |
| `get_group_admins` | List group admins | read | GET | `/group-service/group/{groupId}/members/admin` | web-app |
| `get_group_activity_types` | List group activity types | read | GET | `/group-service/activityTypes` | web-app |
| `create_group` | Create group | write | POST | `/group-service/group` | not-documented |
| `update_group` | Edit group | write | PUT | `/group-service/group/{groupId}` | not-documented |
| `delete_group` | Delete group | delete | DELETE | `/group-service/group/{groupId}` | not-documented |
| `join_group` | Join group | write | POST | `/group-service/group/{groupId}/member/{userProfilePK}` | not-documented |
| `leave_group` | Leave group | write | DELETE | `/group-service/group/{groupId}/member/{userProfilePK}` | not-documented |
| `remove_group_member` | Remove group member | write | DELETE | `/group-service/group/{groupId}/member/{memberProfileId}` | not-documented |
| `update_group_member` | Change group member role | write | PUT | `/group-service/group/{groupId}/member/{memberProfileId}` | web-app |
| `get_my_group_requests` | List my group join requests | read | GET | `/group-service/private/group/request/user/{displayName}` | yes |
| `get_unhandled_group_requests` | List unanswered group requests | read | GET | `/group-service/requestNotHandled/{displayName}` | not-documented |
| `get_group_join_request` | Get a user's group join request | read | GET | `/group-service/group/{groupId}/request/displayName/{userDisplayName}` | web-app |
| `request_to_join_group` | Request to join private group | write | POST | `/group-service/private/group/{groupId}` | web-app |
| `approve_group_join_request` | Approve group join request | write | PUT | `/group-service/private/group/{groupId}` | web-app |
| `deny_group_join_request` | Deny group join request | write | DELETE | `/group-service/private/group/{groupId}` | web-app |
| `invite_to_group` | Invite to group | write | POST | `/group-service/invite/group/{groupId}` | web-app |
| `accept_group_invite` | Accept group invite | write | PUT | `/group-service/invite/group/{groupId}` | web-app |
| `decline_group_invite` | Decline group invite | write | DELETE | `/group-service/invite/group/{groupId}` | web-app |
| `get_group_invites` | List group invites | read | GET | `/group-service/group/{groupId}/invites` | web-app |
| `get_group_rejected_invites` | List rejected group invites | read | GET | `/group-service/group/{groupId}/invites/rejected` | web-app |
| `get_group_announcement` | Get group announcement | read | GET | `/group-service/group/{groupId}/announcement` | not-documented |
| `post_group_announcement` | Post group announcement | write | POST | `/group-service/group/{groupId}/announcement` | web-app |
| `delete_group_announcement` | Delete group announcement | delete | DELETE | `/group-service/group/{groupId}/announcement/{announcementId}` | web-app |
| `get_group_feed` | Get group feed | read | GET | `/web-gateway/group/v2/{groupId}/groupFeed` | yes |
| `get_group_activity_feed` | Get group activities | read | GET | `/web-gateway/group/v2/{groupId}/activityFeed` | not-documented |
| `get_group_activity_feed_item` | Get group activity card | read | GET | `/web-gateway/group/{groupId}/activityFeed/{activityId}` | web-app |
| `get_group_posts` | List group posts | read | GET | `/conversation-service/newspost/{groupId}/GROUP/feed` | web-app |
| `get_group_post` | Get group post | read | GET | `/conversation-service/newspost/{groupId}/GROUP/feed/{postUuid}` | web-app |
| `delete_group_post` | Delete group post | delete | DELETE | `/conversation-service/newspost/{groupId}/GROUP/{postUuid}` | web-app |
| `get_activity_leaderboard` | Get activity leaderboard | read | GET | `/fitnessstats-service/activity/leaderboard/{relationship}` | web-app |
| `get_group_activity_leaderboard` | Get group activity leaderboard | read | GET | `/fitnessstats-service/activity/leaderboard/v2/group/{groupId}/{relationship}` | web-app |
| `get_steps_leaderboard` | Get steps leaderboard | read | GET | `/usersummary-service/stats/wellness/leaderboard/{relationship}` | web-app |
| `get_group_steps_leaderboard` | Get group steps leaderboard | read | GET | `/usersummary-service/stats/wellness/group/leaderboard/{groupId}/{relationship}` | web-app |
| `get_group_leaderboard` | Get group challenge leaderboard | read | GET | `/groupchallenge-service/leaderboard/{userType}/group/{groupId}` | yes |
| `get_notifications` | List notifications | read | GET | `/notification-service/notification/notification/cursor` | yes |
| `get_notification_inbox` | Get notification inbox | read | GET | `/notification-service/notification/inbox` | not-documented |
| `dismiss_notification` | Dismiss notification | write | PUT | `/notification-service/notification/{notificationId}/dismiss/{dismiss}` | not-documented |
| `get_unread_notification_counts` | Get unread counts | read | GET | `/web-gateway/inbox/unreadBubble` | yes |
| `get_inbox_requests` | List pending requests | read | GET | `/web-gateway/inbox/v2/requests` | not-documented |
| `get_inbox_request_count` | Count pending requests | read | GET | `/web-gateway/inbox/v2/request/count` | web-app |

## activities (98)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `count_activities` | Count activities | read | GET | `/activitylist-service/activities/count` | not-documented |
| `get_activities` | List activities | read | GET | `/activitylist-service/activities/search/activities` | not-documented |
| `get_activities_fordate` | Get activities for date | read | GET | `/mobile-gateway/heartRate/forDate/{date}` | not-documented |
| `update_activity` ★ | Update activity | write | PUT | `/activity-service/activity/{activityId}` | yes |
| `set_activity_name` ★ | Rename activity | write | PUT | `/activity-service/activity/{activityId}` | not-documented |
| `set_activity_type` ★ | Change activity type | write | PUT | `/activity-service/activity/{activityId}` | not-documented |
| `set_activity_description` ★ | Set activity description | write | PUT | `/activity-service/activity/{activityId}` | not-documented |
| `create_manual_activity_from_json` | Create manual activity | write | POST | `/activity-service/activity` | not-documented |
| `create_manual_activity` ★ | Create simple manual activity | write | POST | `/activity-service/activity` | not-documented |
| `get_last_activity` ★ | Get latest activity | read | GET | `/activitylist-service/activities/search/activities` | not-documented |
| `upload_activity` | Upload activity | write | POST | `/upload-service/upload` | yes |
| `import_activity` | Import activity | write | POST | `/upload-service/upload/{extension}` | not-documented |
| `delete_activity` | Delete activity | delete | DELETE | `/activity-service/activity/{activityId}` | not-documented |
| `get_activities_by_date` ★ | List activities by date | read | GET | `/activitylist-service/activities/search/activities` | not-documented |
| `get_progress_summary_between_dates` | Summarize activity progress | read | GET | `/fitnessstats-service/activity` | yes |
| `get_training_load_activities` | Get activity training load | read | GET | `/fitnessstats-service/activity/all` | not-documented |
| `get_activity_types` | List activity types | read | GET | `/activity-service/activity/activityTypes` | not-documented |
| `download_activity` | Download activity as TCX | read | GET | `/download-service/export/tcx/activity/{activityId}` | not-documented |
| `download_activity.original` | Download original activity | read | GET | `/download-service/files/activity/{activityId}` | not-documented |
| `download_activity.gpx` | Download activity as GPX | read | GET | `/download-service/export/gpx/activity/{activityId}` | not-documented |
| `download_activity.kml` | Download activity as KML | read | GET | `/download-service/export/kml/activity/{activityId}` | not-documented |
| `download_activity.csv` | Download activity splits as CSV | read | GET | `/download-service/export/csv/activity/{activityId}` | not-documented |
| `get_activity_splits` | Get activity splits | read | GET | `/activity-service/activity/{activityId}/splits` | not-documented |
| `get_activity_typed_splits` | Get typed activity splits | read | GET | `/activity-service/activity/{activityId}/typedsplits` | not-documented |
| `get_activity_split_summaries` | Get split summaries | read | GET | `/activity-service/activity/{activityId}/split_summaries` | not-documented |
| `get_activity_weather` | Get activity weather | read | GET | `/activity-service/activity/{activityId}/weather` | not-documented |
| `get_activity_hr_in_timezones` | Get activity HR zones | read | GET | `/activity-service/activity/{activityId}/hrTimeInZones` | not-documented |
| `get_activity_power_in_timezones` | Get activity power zones | read | GET | `/activity-service/activity/{activityId}/powerTimeInZones` | not-documented |
| `get_activity` | Get activity | read | GET | `/activity-service/activity/{activityId}` | not-documented |
| `get_activity_details` | Get activity chart details | read | GET | `/activity-service/activity/{activityId}/details` | not-documented |
| `get_activity_images` ★ | Get activity images | read | GET | `/activity-service/activity/{activityId}` | not-documented |
| `get_activity_exercise_sets` | Get exercise sets | read | GET | `/activity-service/activity/{activityId}/exerciseSets` | not-documented |
| `set_activity_exercise_sets` | Replace exercise sets | write | PUT | `/activity-service/activity/{activityId}/exerciseSets` | not-documented |
| `get_available_metrics` | List available fitness metrics | read | GET | `/fitnessstats-service/activity/availableMetrics` | yes |
| `get_weekly_activity_stats` | Get weekly activity statistics | read | GET | `/userstats-service/activities/weekly/{displayName}` | yes |
| `search_activities` | Search activities | read | GET | `/activitylist-service/activities/search/activities` | yes |
| `get_fastest_splits` | Get fastest splits | read | GET | `/activitylist-service/activities/fastest-splits` | yes |
| `get_favorite_activities` | List favorite activities | read | GET | `/activitylist-service/activities/favorite/{displayName}` | yes-empty |
| `set_activity_favorite` ★ | Set activity favorite | write | PUT | `/activity-service/activity/{activityId}` | yes |
| `get_activity_laps` | Get activity laps | read | GET | `/activity-service/activity/{activityId}/laps` | yes |
| `get_activity_rounds` | Get activity rounds | read | GET | `/activity-service/activity/{activityId}/rounds` | yes-empty |
| `get_activity_step_details` | Get workout step details | read | GET | `/activity-service/activity/{activityId}/stepdetails` | yes-empty |
| `get_activity_jump_details` | Get activity jump details | read | GET | `/activity-service/activity/{activityId}/jumpDetails` | yes-empty |
| `get_activity_subsecond_details` | Get subsecond activity details | read | GET | `/activity-service/activity/{activityId}/subseconddetails` | yes-empty |
| `get_activity_swim_details` | Get swim activity details | read | GET | `/activity-service/activity/{activityId}/swimDetails` | yes-empty |
| `get_activity_map_details` | Get activity map details | read | GET | `/activity-service/activity/{activityId}/mapdetails` | yes |
| `get_activity_polyline` | Get activity polyline | read | GET | `/activity-service/activity/polyline/{activityId}` | yes |
| `get_activity_power_curve` | Get activity power curve | read | GET | `/activity-service/activity/{activityId}/powerCurve` | yes-empty |
| `get_adjacent_activities` ★ | Get previous activity | read | GET | `/activity-service/activity/{activityId}/prev` | yes |
| `get_adjacent_activities.next` | Get next activity | read | GET | `/activity-service/activity/{activityId}/next` | yes |
| `get_activity_event_types` | List activity event types | read | GET | `/activity-service/activity/eventTypes` | yes |
| `upload_activity_image` | Add photo to activity | write | POST | `/activity-service/activity/{activityId}/image` | yes |
| `delete_activity_image` | Delete activity photo | delete | DELETE | `/activity-service/activity/{activityId}/image/{imageId}` | yes |
| `reorder_activity_images` | Reorder activity photos | write | PUT | `/activity-service/activity/{activityId}/images/order` | web-app |
| `set_activity_privacy` | Set activity privacy | write | PUT | `/activity-service/activity/{activityId}` | not-documented |
| `set_activity_perceived_effort` | Set perceived effort (RPE) | write | PUT | `/activity-service/activity/{activityId}` | not-documented |
| `set_activity_feel` | Set how an activity felt | write | PUT | `/activity-service/activity/{activityId}` | not-documented |
| `set_activity_event_type` | Set activity event type | write | PUT | `/activity-service/activity/{activityId}` | not-documented |
| `set_activity_dogs` | Set dogs on activity | write | PUT | `/activity-service/activity/{activityId}` | yes |
| `exclude_activity_from_physio_metrics` | Exclude activity from training metrics | write | PUT | `/activity-service/activity/{activityId}` | web-app |
| `set_activity_power_curve_exclusion` | Exclude activity from power curve | write | PATCH | `/activity-service/activity/{activityId}/powerCurve` | web-app |
| `set_activity_elevation_correction` | Toggle elevation correction | write | POST | `/activity-service/activity/toggleElevationCorrection/{activityId}` | web-app |
| `trim_activity` | Trim activity | write | PUT | `/activity-service/activity/{activityId}/reconstruct` | not-documented |
| `restore_original_activity` | Restore original activity | write | PUT | `/activity-service/activity/{activityId}/reconstruct` | not-documented |
| `restore_original_multisport_activity` | Restore original multisport activity | write | DELETE | `/activity-service/activity/v2/{activityId}/reconstruct` | web-app |
| `get_activity_trim_data` | Get activity trim data | read | GET | `/activity-service/activity/v2/{activityId}/reconstruct` | web-app |
| `set_activity_typed_splits` | Edit split types | write | PATCH | `/activity-service/activity/{activityId}/typedsplits` | web-app |
| `get_activity_workouts` | Get activity's workout | read | GET | `/activity-service/activity/{activityId}/workouts` | not-documented |
| `get_activity_connect_iq_data` | Get Connect IQ data fields | read | GET | `/activity-service/activity/{activityId}/connectIQDisplayInfo` | web-app |
| `get_activity_time_in_gear` | Get time in gear | read | GET | `/activity-service/activity/{activityId}/timeInGear` | web-app |
| `get_activity_running_form` | Get running form details | read | GET | `/activity-service/activity/{activityId}/running-form-details` | web-app |
| `get_activity_clips` | Get activity clips | read | GET | `/activity-service/activity/{activityId}/clips` | web-app |
| `get_activity_cycling_dynamics` | Get cycling dynamics for an effort | read | GET | `/activity-service/activity/{activityId}/cyclingDynamicsForMaxAvgPowerDuration` | web-app |
| `get_activity_stamina_time_in_zones` | Get stamina time in zones | read | GET | `/activity-service/activity/{activityId}/stamina-time-in-zones/{staminaMetric}` | web-app |
| `get_activity_full_polyline` | Get full-resolution track | read | GET | `/activity-service/activity/{activityId}/polyline/full-resolution` | web-app |
| `get_activity_resources` | Get photos of several activities | read | POST | `/activity-service/activity/resources/{displayName}` | web-app |
| `get_bulk_activity_privacy` | Get bulk activity privacy | read | GET | `/activity-service/activity/privacy/bulk` | not-documented |
| `set_bulk_activity_privacy` | Set privacy of all past activities | write | POST | `/activity-service/activity/privacy/bulk` | not-documented |
| `get_pending_activities` | List pending activities | read | GET | `/pendingactivity-service/pending-activities` | yes |
| `get_pending_activity` | Get pending activity | read | GET | `/pendingactivity-service/pending-activities/{date}/{pendingActivityUuid}` | web-app |
| `save_pending_activity` | Save pending activity | write | PUT | `/pendingactivity-service/pending-activities/{date}/{pendingActivityUuid}` | web-app |
| `get_monthly_activity_statistics` | Get monthly activity statistics | read | GET | `/userstats-service/statistics/monthly/{displayName}` | not-documented |
| `get_current_max_dive_number` | Get latest dive number | read | GET | `/userprofile-service/userprofile/currentMaxDiveNumber` | web-app |
| `get_dog_lifetime_stats` | Get lifetime dog activity totals | read | GET | `/fitnessstats-service/activity-animal/dog/stats/lifetime` | yes-empty |
| `get_dog_stats` | Get dog activity stats | read | POST | `/fitnessstats-service/activity-animal/dog/stats/bulk` | yes-empty |
| `get_multi_day_activities` | List multi-day activities | read | GET | `/multidayactivity-service/multi-day-activity/list` | web-app |
| `get_multi_day_activity` | Get multi-day activity | read | GET | `/multidayactivity-service/multi-day-activity/{multiDayActivityUuid}` | web-app |
| `get_multi_day_activity_activities` | List activities of a multi-day activity | read | GET | `/multidayactivity-service/multi-day-activity/{multiDayActivityUuid}/activities` | web-app |
| `get_multi_day_activity_map` | Get multi-day activity map | read | GET | `/multidayactivity-service/multi-day-activity/{multiDayActivityUuid}/activities/mapdetails` | web-app |
| `get_multi_day_activity_elevation` | Get multi-day activity elevation | read | GET | `/multidayactivity-service/multi-day-activity/{multiDayActivityUuid}/activities/elevation` | web-app |
| `get_multi_day_activity_daily_notes` | Get multi-day activity notes | read | GET | `/multidayactivity-service/multi-day-activity/{multiDayActivityUuid}/daily-notes` | web-app |
| `set_multi_day_activity_daily_notes` | Edit multi-day activity notes | write | PATCH | `/multidayactivity-service/multi-day-activity/{multiDayActivityUuid}/daily-notes` | web-app |
| `get_multi_day_activity_live_track` | Get multi-day LiveTrack sessions | read | GET | `/multidayactivity-service/multi-day-activity/{multiDayActivityUuid}/liveTrackSessions` | web-app |
| `get_multi_day_activity_lifetime_stats` | Get multi-day activity lifetime stats | read | GET | `/multidayactivity-service/multi-day-activity/lifetime-stats` | web-app |
| `validate_multi_day_activity_dates` | Check multi-day activity dates | read | GET | `/multidayactivity-service/multi-day-activity/validate/daterange` | web-app |
| `create_multi_day_activity` | Create multi-day activity | write | POST | `/multidayactivity-service/multi-day-activity` | web-app |
| `update_multi_day_activity` | Edit multi-day activity | write | PUT | `/multidayactivity-service/multi-day-activity/{multiDayActivityUuid}` | web-app |
| `delete_multi_day_activity` | Delete multi-day activity | delete | DELETE | `/multidayactivity-service/multi-day-activity/{multiDayActivityUuid}` | web-app |

## segments (19)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `get_activity_segments` | Get activity segments | read | GET | `/segment-service/segment/list/{activityId}` | yes-empty |
| `search_segments` | Search segments | read | POST | `/segment-service/segment/filterSegments` | not-documented |
| `get_segment` | Get segment | read | GET | `/segment-service/segment/{segmentUuid}` | yes |
| `get_segment_classifications` | List segment classifications | read | GET | `/segment-service/segment/classifications` | yes |
| `get_segment_surface_types` | List segment surface types | read | GET | `/segment-service/segment/surfaceTypes` | yes |
| `get_activity_segment_track` | Get activity track for a segment | read | GET | `/segment-service/segment/activity/{activityId}` | not-documented |
| `create_segment` | Create segment | write | POST | `/segment-service/segment/` | not-documented |
| `update_segment` | Edit segment | write | PUT | `/segment-service/segment/{segmentUuid}` | web-app |
| `delete_segment` | Delete segment | delete | DELETE | `/segment-service/segment/{segmentUuid}` | not-documented |
| `star_segment` | Star segment | write | PUT | `/segment-service/segment/user/{segmentPk}` | not-documented |
| `unstar_segment` | Unstar segment | write | DELETE | `/segment-service/segment/user/{segmentPk}` | not-documented |
| `get_segment_leaderboard` | Get segment leaderboard | read | POST | `/segment-service/leaderboard/search/` | not-documented |
| `get_segment_rank` | Get my segment rank | read | GET | `/segment-service/leaderboard/segment/{segmentUuid}/rank/{displayName}` | yes |
| `get_activity_segment_rank` | Get segment effort of an activity | read | GET | `/segment-service/leaderboard/activity/{activityId}/segment/{segmentUuid}/rank/{displayName}` | web-app |
| `rematch_activity_segments` | Rematch activity against segments | write | PUT | `/activity-service/activity/segment/{activityId}` | web-app |
| `get_group_segment` | Get group segment | read | GET | `/segment-service/segment/group/{groupPk}/segment/{segmentPk}` | web-app |
| `update_group_segment` | Edit group segment | write | PUT | `/segment-service/segment/group/{groupPk}/segment/{segmentPk}` | web-app |
| `remove_group_segment` | Remove segment from group | write | DELETE | `/segment-service/segment/group/{groupPk}/segment/{segmentPk}` | web-app |
| `send_segment_to_device` | Send segment to device | write | POST | `/devicemessage-service/devicemessage/messages` | web-app |

## health (92)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `get_stats` | Get daily stats | read | GET | `/usersummary-service/usersummary/daily/{displayName}` | not-documented |
| `get_user_summary` | Get daily user summary | read | GET | `/usersummary-service/usersummary/daily/{displayName}` | not-documented |
| `get_steps_data` | Get intraday steps | read | GET | `/wellness-service/wellness/dailySummaryChart/{displayName}` | yes |
| `get_floors` | Get intraday floors | read | GET | `/wellness-service/wellness/floorsChartData/daily/{date}` | not-documented |
| `get_daily_steps` ★ | Get daily steps | read | GET | `/usersummary-service/stats/steps/daily/{start}/{end}` | yes |
| `get_weekly_steps` | Get weekly steps | read | GET | `/usersummary-service/stats/steps/weekly/{end}/{weeks}` | not-documented |
| `get_weekly_stress` | Get weekly stress | read | GET | `/usersummary-service/stats/stress/weekly/{end}/{weeks}` | not-documented |
| `get_weekly_intensity_minutes` | Get weekly intensity minutes | read | GET | `/usersummary-service/stats/im/weekly/{start}/{end}` | not-documented |
| `get_heart_rates` | Get daily heart rates | read | GET | `/wellness-service/wellness/dailyHeartRate/{displayName}` | yes |
| `get_body_battery` | Get Body Battery | read | GET | `/wellness-service/wellness/bodyBattery/reports/daily` | not-documented |
| `get_body_battery_events` | Get Body Battery events | read | GET | `/wellness-service/wellness/bodyBattery/events/{date}` | not-documented |
| `add_hydration_data` ★ | Log hydration | write | PUT | `/usersummary-service/usersummary/hydration/log` | not-documented |
| `get_hydration_data` | Get daily hydration | read | GET | `/usersummary-service/usersummary/hydration/daily/{date}` | not-documented |
| `get_respiration_data` | Get daily respiration | read | GET | `/wellness-service/wellness/daily/respiration/{date}` | not-documented |
| `get_spo2_data` ★ | Get daily SpO2 | read | GET | `/wellness-service/wellness/daily/spo2/{date}` | yes |
| `get_intensity_minutes_data` | Get daily intensity minutes | read | GET | `/wellness-service/wellness/daily/im/{date}` | not-documented |
| `get_all_day_stress` | Get all-day stress | read | GET | `/wellness-service/wellness/dailyStress/{date}` | not-documented |
| `get_all_day_events` | Get all-day events | read | GET | `/wellness-service/wellness/dailyEvents` | yes |
| `get_sleep_data` | Get legacy sleep data | read | GET | `/wellness-service/wellness/dailySleepData/{displayName}` | yes |
| `get_sleep_daily` ★ | Get daily sleep history | read | GET | `/sleep-service/stats/sleep/daily/{start}/{end}` | not-documented |
| `get_stress_data` | Get stress data | read | GET | `/wellness-service/wellness/dailyStress/{date}` | not-documented |
| `get_lifestyle_logging_data` | Get lifestyle logging | read | GET | `/lifestylelogging-service/dailyLog/{date}` | not-documented |
| `get_rhr_day` | Get daily resting heart rate | read | GET | `/userstats-service/wellness/daily/{displayName}` | not-documented |
| `get_rhr_daily` ★ | Get resting heart rate history | read | GET | `/userstats-service/wellness/daily/{displayName}` | not-documented |
| `get_calories_daily` ★ | Get daily calorie history | read | GET | `/userstats-service/wellness/daily/{displayName}` | not-documented |
| `get_hrv_data` | Get daily HRV | read | GET | `/hrv-service/hrv/{date}` | not-documented |
| `get_hrv_data_range` | Get HRV history | read | GET | `/hrv-service/hrv/daily/{start}/{end}` | not-documented |
| `download_health_snapshot` | Download daily Health Snapshot | read | GET | `/download-service/files/wellness/{date}` | not-documented |
| `get_jetlag_trips` | List jet lag trips | read | GET | `/jetlag-service/jetlag/trip/all` | not-documented |
| `add_jetlag_trip` ★ | Add jet lag trip | write | POST | `/jetlag-service/jetlag/trip` | not-documented |
| `update_jetlag_trip` ★ | Replace jet lag trip | write | PUT | `/jetlag-service/jetlag/trip` | not-documented |
| `delete_jetlag_trip` | Delete jet lag trip | delete | DELETE | `/jetlag-service/jetlag/trip/{tripId}` | not-documented |
| `get_daily_stats` | Get daily wellness statistics | read | GET | `/usersummary-service/stats/daily/{start}/{end}` | yes |
| `get_daily_stats.aggregated` | Get aggregated daily wellness statistics | read | GET | `/usersummary-service/stats/daily/aggregated/{start}/{end}` | yes |
| `get_daily_heart_rate_stats` | Get daily heart-rate statistics | read | GET | `/usersummary-service/stats/heartRate/daily/{start}/{end}` | yes |
| `get_weekly_heart_rate_stats` | Get weekly heart-rate statistics | read | GET | `/usersummary-service/stats/heartRate/weekly/{end}/{weeks}` | yes |
| `get_daily_stress_stats` | Get daily stress statistics | read | GET | `/usersummary-service/stats/stress/daily/{start}/{end}` | yes |
| `get_daily_body_battery_stats` | Get daily Body Battery statistics | read | GET | `/usersummary-service/stats/bodybattery/daily/{start}/{end}` | yes |
| `get_daily_intensity_minutes_stats` | Get daily intensity statistics | read | GET | `/usersummary-service/stats/im/daily/{start}/{end}` | yes |
| `get_daily_respiration_stats` | Get daily respiration statistics | read | GET | `/usersummary-service/stats/respiration/daily/{start}/{end}` | yes |
| `get_daily_floors_stats` | Get daily floor statistics | read | GET | `/usersummary-service/stats/floors/daily/{start}/{end}` | yes |
| `get_weekly_floors_stats` | Get weekly floor statistics | read | GET | `/usersummary-service/stats/floors/weekly/{end}/{weeks}` | yes |
| `get_daily_hydration_stats` | Get daily hydration statistics | read | GET | `/usersummary-service/stats/hydration/daily/{start}/{end}` | yes-empty |
| `get_weekly_hydration_stats` | Get weekly hydration statistics | read | GET | `/usersummary-service/stats/hydration/weekly/{end}/{weeks}` | yes-empty |
| `get_weekly_calories_stats` | Get weekly calorie statistics | read | GET | `/usersummary-service/stats/calories/weekly/{end}/{weeks}` | yes |
| `get_monthly_steps` | Get monthly steps | read | GET | `/usersummary-service/stats/steps/monthly/{end}/{months}` | yes |
| `get_stats_averages` | Get wellness averages | read | GET | `/usersummary-service/stats/averages/{start}/{end}` | yes |
| `get_lifetime_totals` | Get lifetime totals | read | GET | `/usersummary-service/stats/connectLifetimeTotals/{displayName}` | yes |
| `get_daily_summaries` | Get daily summaries | read | GET | `/usersummary-service/v2/dailysummaries` | yes |
| `get_week_average_resting_hr` | Get weekly average resting HR | read | GET | `/usersummary-service/usersummary/weekAverageRestingHR/{displayName}` | yes |
| `get_hydration_all_data` | Get complete hydration data | read | GET | `/usersummary-service/usersummary/hydration/allData/{date}` | yes |
| `get_daily_movement` | Get daily movement | read | GET | `/wellness-service/wellness/dailyMovement` | yes |
| `set_steps_goal` ★ | Set daily step goal | write | PUT | `/wellness-service/wellness/wellness-goals/consolidated/steps/{date}` | yes |
| `get_sync_timestamp` | Get last sync timestamp | read | GET | `/wellness-service/wellness/syncTimestamp` | yes |
| `get_hourly_intensity_minutes` | Get hourly intensity minutes | read | GET | `/wellness-service/stats/hourly/im/{end}/{days}` | yes |
| `get_weekly_wellness_stats` | Get weekly wellness metrics | read | GET | `/userstats-service/wellness/weekly/{displayName}` | yes |
| `get_monthly_wellness_stats` | Get monthly wellness metrics | read | GET | `/userstats-service/wellness/monthly/{displayName}` | yes |
| `get_user_statistics` | Get user activity statistics | read | GET | `/userstats-service/statistics/{displayName}` | yes |
| `get_daily_sleep` | Get daily sleep | read | GET | `/sleep-service/sleep/dailySleepData` | yes |
| `get_naps` | Get naps | read | GET | `/sleep-service/sleep/naps/{date}` | yes-empty |
| `get_sleep_stats_weekly` | Get weekly sleep statistics | read | GET | `/sleep-service/stats/sleep/weekly/{end}/{weeks}` | yes |
| `get_sleep_stats_overall` | Get overall sleep statistics | read | GET | `/sleep-service/stats/sleep/overall/{start}/{end}` | yes |
| `get_health_snapshots` | List daily Health Snapshots | read | GET | `/wellnessactivity-service/activity/summary/{date}` | yes-empty |
| `get_health_snapshots_range` | List Health Snapshots by range | read | GET | `/wellnessactivity-service/activity/summary/range/{start}/{end}` | yes |
| `get_health_snapshot` | Get Health Snapshot | read | GET | `/wellnessactivity-service/activity/summary/{date}/{snapshotUuid}` | yes |
| `get_health_snapshot_epochs` | Get Health Snapshot epochs | read | GET | `/wellnessactivity-service/activity/epoch/{snapshotUuid}` | yes |
| `download_health_snapshot_session` | Download Health Snapshot session | read | GET | `/download-service/files/wellness/activity/{date}/{snapshotUuid}` | yes |
| `get_ecg_daily` | Get daily ECG recordings | read | GET | `https://ghs.{domain}/ghs/ecg/v1/ecg/daily` | yes |
| `get_ecg_list` | List ECG recordings | read | GET | `https://ghs.{domain}/ghs/ecg/v1/ecg/list` | yes |
| `get_ecg` | Get ECG waveform | read | GET | `https://ghs.{domain}/ghs/ecg/v1/ecg/{ecgId}` | no |
| `get_jetlag_status` | Get daily jet lag guidance | read | GET | `/jetlag-service/jetlag/status/daily/{date}` | yes-empty |
| `get_daily_sleep_record` | Get editable sleep record | read | GET | `/sleep-service/sleep/dailySleep` | yes |
| `set_sleep_window` | Change sleep and wake times | write | PUT | `/sleep-service/sleep/dailySleep/{sleepId}` | yes |
| `add_manual_sleep` | Add sleep manually | write | POST | `/sleep-service/sleep/dailySleep` | web-app |
| `set_sleep_note` | Set sleep note | write | PUT | `/sleep-service/sleep/dailySleep/{date}/note` | not-documented |
| `get_sleep_summaries` | Get sleep summaries by date | read | GET | `/sleep-service/sleep/dailySleepSummariesByDate` | not-documented |
| `add_nap` | Log a nap | write | POST | `/sleep-service/sleep/nap` | not-documented |
| `update_nap` | Edit nap | write | PUT | `/sleep-service/sleep/nap/{date}/{startTimeMillis}/{endTimeMillis}` | web-app |
| `delete_nap` | Delete nap | delete | DELETE | `/sleep-service/sleep/nap/{date}/{startTimeMillis}` | not-documented |
| `get_health_snapshot_list` | List Health Snapshots | read | GET | `/wellnessactivity-service/activity/summary/list` | yes |
| `rename_health_snapshot` | Rename Health Snapshot | write | PATCH | `/wellnessactivity-service/activity/{date}/{snapshotUuid}/name` | not-documented |
| `set_health_snapshot_note` | Set Health Snapshot note | write | PATCH | `/wellnessactivity-service/activity/{date}/{snapshotUuid}/notes` | not-documented |
| `delete_health_snapshot` | Delete Health Snapshot | delete | DELETE | `/wellnessactivity-service/activity/{date}/{snapshotUuid}` | not-documented |
| `get_body_battery_insight` | Get today's Body Battery insight | read | GET | `/wellness-service/wellness/bodyBattery/messagingToday` | web-app |
| `delete_daily_event` | Delete auto-detected event | delete | DELETE | `/wellness-service/wellness/dailyEvent/` | web-app |
| `delete_abnormal_heart_rate_alert` | Delete abnormal heart-rate alert | delete | DELETE | `/wellness-service/wellness/abnormalHeartRate/{alertId}` | web-app |
| `update_hydration_settings` | Update daily hydration settings | write | PUT | `/usersummary-service/usersummary/hydration/allData/{date}` | web-app |
| `get_manual_stress_readings` | Get manual stress readings | read | GET | `/metrics-service/internal/manualstresslevel/daily/{userProfilePK}/{start}/{end}` | not-documented |
| `get_health_status` | Get Health Status | read | GET | `/healthstatus-service/healthstatus/summary/{date}` | web-app |
| `get_health_status_range` | Get Health Status history | read | GET | `/healthstatus-service/healthstatus/summary/{start}/{end}` | web-app |
| `get_weekly_pushes` | Get weekly pushes | read | GET | `/usersummary-service/stats/pushes/weekly/{end}/{weeks}` | not-documented |
| `get_monthly_pushes` | Get monthly pushes | read | GET | `/usersummary-service/stats/pushes/monthly/{end}/{months}` | not-documented |

## metrics (63)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `get_max_metrics` | Get daily max metrics | read | GET | `/metrics-service/metrics/maxmet/daily/{date}/{date}` | not-documented |
| `get_max_metrics_range` | Get max metric history | read | GET | `/metrics-service/metrics/maxmet/{aggregation}/{start}/{end}` | yes |
| `get_functional_threshold_power_range` | Get FTP history | read | GET | `/biometric-service/stats/functionalThresholdPower/range/{start}/{end}` | not-documented |
| `get_lactate_threshold` ★ | Get latest lactate threshold | read | GET | `/biometric-service/biometric/latestLactateThreshold` | not-documented |
| `get_lactate_threshold.latest-power` | Get latest lactate power | read | GET | `/biometric-service/biometric/powerToWeight/latest/{date}` | not-documented |
| `get_lactate_threshold.range-speed` | Get lactate threshold speed history | read | GET | `/biometric-service/stats/lactateThresholdSpeed/range/{start}/{end}` | not-documented |
| `get_lactate_threshold.range-heart-rate` | Get lactate threshold HR history | read | GET | `/biometric-service/stats/lactateThresholdHeartRate/range/{start}/{end}` | not-documented |
| `get_lactate_threshold.range-power` | Get lactate threshold power history | read | GET | `/biometric-service/stats/functionalThresholdPower/range/{start}/{end}` | not-documented |
| `get_training_readiness` | Get training readiness | read | GET | `/metrics-service/metrics/trainingreadiness/{date}` | not-documented |
| `get_morning_training_readiness` ★ | Get morning training readiness | read | GET | `/metrics-service/metrics/trainingreadiness/{date}` | not-documented |
| `get_training_four_week_load_balance` | Get four-week load balance | read | GET | `/metrics-service/metrics/trainingloadbalance/latest/{date}` | not-documented |
| `get_daily_training_status` | Get daily training status | read | GET | `/metrics-service/metrics/trainingstatus/daily/{date}` | not-documented |
| `get_endurance_score` | Get daily endurance score | read | GET | `/metrics-service/metrics/endurancescore` | yes |
| `get_endurance_score.range` | Get endurance score history | read | GET | `/metrics-service/metrics/endurancescore/stats` | yes |
| `get_running_tolerance` | Get running tolerance | read | GET | `/metrics-service/metrics/runningtolerance/stats` | not-documented |
| `get_race_predictions` ★ | Get latest race predictions | read | GET | `/metrics-service/metrics/racepredictions/latest/{displayName}` | not-documented |
| `get_race_predictions.range` | Get race prediction history | read | GET | `/metrics-service/metrics/racepredictions/{aggregation}/{displayName}` | not-documented |
| `get_training_status` | Get aggregated training status | read | GET | `/metrics-service/metrics/trainingstatus/aggregated/{date}` | not-documented |
| `get_fitnessage_data` | Get legacy fitness age | read | GET | `/fitnessage-service/fitnessage/{date}` | not-documented |
| `get_hill_score` | Get daily hill score | read | GET | `/metrics-service/metrics/hillscore` | yes |
| `get_hill_score.range` | Get hill score history | read | GET | `/metrics-service/metrics/hillscore/stats` | not-documented |
| `get_cycling_ftp` | Get latest cycling FTP | read | GET | `/biometric-service/biometric/latestFunctionalThresholdPower/CYCLING` | not-documented |
| `get_heart_rate_zones` | Get legacy heart-rate zones | read | GET | `/biometric-service/heartRateZones` | not-documented |
| `get_power_zones` | Get power zones | read | GET | `/biometric-service/powerZones/sports/all` | not-documented |
| `get_power_zones_for_sport` | Get sport power zones | read | GET | `/biometric-service/powerZones/sport/{sport}` | not-documented |
| `get_max_metrics_latest` | Get latest max metrics | read | GET | `/metrics-service/metrics/maxmet/latest/{date}` | yes |
| `get_training_readiness_range` | Get training readiness history | read | GET | `/metrics-service/metrics/trainingreadiness/{start}/{end}` | yes |
| `get_weekly_training_status` | Get weekly training status | read | GET | `/metrics-service/metrics/trainingstatus/weekly/{displayName}` | yes |
| `get_heat_altitude_acclimation` | Get latest acclimation | read | GET | `/metrics-service/metrics/heataltitudeacclimation/latest/{date}` | yes |
| `get_heat_altitude_acclimation_range` | Get acclimation history | read | GET | `/metrics-service/metrics/heataltitudeacclimation/{aggregation}/{start}/{end}` | yes |
| `get_cycling_ability` | Get latest cycling ability | read | GET | `/metrics-service/metrics/cycling-ability/latest` | yes |
| `get_cycling_ability_range` | Get cycling ability history | read | GET | `/metrics-service/metrics/cycling-ability` | yes |
| `get_running_economy` | Get latest running economy | read | GET | `/metrics-service/metrics/runningeconomy/latest/{date}` | yes-empty |
| `get_running_economy_range` | Get running economy history | read | GET | `/metrics-service/metrics/runningeconomy/{aggregation}` | yes-empty |
| `get_stamina_curve` | Get stamina curve | read | GET | `/metrics-service/metrics/stamina-curve/latest` | yes-empty |
| `update_heart_rate_zones` | Update heart-rate zones | write | PUT | `/biometric-service/heartRateZones/` | yes |
| `update_power_zones` | Update power zones | write | PUT | `/biometric-service/powerZones/all` | yes |
| `get_heart_rate_zones_v2` | Get heart-rate zones v2 | read | GET | `/biometric-service/heartRateZones/v2` | yes |
| `get_biometric_stats` | Get biometric statistics | read | GET | `/biometric-service/stats` | yes |
| `get_power_to_weight_range` | Get power-to-weight history | read | GET | `/biometric-service/stats/powerToWeight/range/{start}/{end}` | yes |
| `get_critical_swim_speed` | Get latest critical swim speed | read | GET | `/biometric-service/criticalSwimSpeed/latest/{date}` | yes-empty |
| `get_critical_swim_speed_range` | Get critical swim speed history | read | GET | `/biometric-service/criticalSwimSpeed/range/{start}/{end}` | yes-empty |
| `get_glucose_data` | Get daily glucose | read | GET | `/biometric-service/biometric/glucose/{date}` | yes-empty |
| `get_glucose_data_range` | Get glucose history | read | GET | `/biometric-service/biometric/glucose/{start}/{end}` | yes-empty |
| `get_current_biometrics` | Get current biometrics | read | GET | `/userprofile-service/biometric/current/{displayName}` | yes |
| `get_power_curve` | Get power curve | read | GET | `/fitnessstats-service/powerCurve` | yes-empty |
| `get_one_rep_max` | Get current one-rep maxima | read | GET | `/fitnessstats-service/vbt-stats/one-rep-max/current/{date}` | yes-empty |
| `get_one_rep_max.exercise` | Get exercise one-rep max | read | GET | `/fitnessstats-service/vbt-stats/one-rep-max/{exerciseType}/current/{date}` | yes-empty |
| `get_one_rep_max_history` | Get one-rep max history | read | GET | `/fitnessstats-service/vbt-stats/one-rep-max/{exerciseType}/{aggregation}` | no |
| `get_fitness_age_details` | Get fitness age details | read | GET | `/fitnessage-service/fitnessage/v2/{date}` | yes |
| `get_fitness_age_daily` | Get daily fitness age | read | GET | `/fitnessage-service/stats/daily/{start}/{end}` | yes |
| `get_fitness_age_weekly` | Get weekly fitness age | read | GET | `/fitnessage-service/stats/weekly/{end}/{weeks}` | yes |
| `get_spo2_acclimation_data` | Get SpO2 acclimation | read | GET | `/wellness-service/wellness/daily/spo2acclimation/{date}` | yes |
| `get_acclimation_stats` | Get acclimation statistics | read | GET | `/wellness-service/stats/daily/acclimation` | yes |
| `get_demographic_comparison_options` | Get comparison options | read | GET | `/gcs-insights/api/demographics/selections` | yes |
| `get_demographic_comparison` | Compare with other Garmin users | read | GET | `/gcs-insights/api/demographics/compare` | yes |
| `get_demographic_comparison_preferences` | Get comparison preferences | read | GET | `/userpreference-service/demographicComparisonPreferences` | yes |
| `get_event_race_time_projection` | Get race time projection for an event | read | GET | `/metrics-service/metrics/eventracetimeprojections/{eventId}/{start}/{end}` | web-app |
| `set_critical_swim_speed` | Set critical swim speed | write | POST | `/biometric-service/criticalSwimSpeed` | not-documented |
| `delete_critical_swim_speed` | Delete critical swim speed | delete | DELETE | `/biometric-service/criticalSwimSpeed/{timestamp}/{version}` | not-documented |
| `add_glucose_reading` | Log blood glucose | write | POST | `/biometric-service/biometric/glucose` | web-app |
| `update_glucose_reading` | Edit blood glucose reading | write | PUT | `/biometric-service/biometric/glucose` | web-app |
| `delete_glucose_reading` | Delete blood glucose reading | delete | DELETE | `/biometric-service/biometric/glucose/{userMeasurementTimestamp}` | web-app |

## body (21)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `get_stats_and_body` ★ | Get daily stats and body composition | read | GET | `/usersummary-service/usersummary/daily/{displayName}` | not-documented |
| `get_body_composition` | Get body composition | read | GET | `/weight-service/weight/dateRange` | not-documented |
| `add_body_composition` ★ | Add body composition | write | POST | `/upload-service/upload` | not-documented |
| `add_weigh_in` ★ | Add weigh-in | write | POST | `/weight-service/user-weight` | not-documented |
| `add_weigh_in_with_timestamps` ★ | Add timestamped weigh-in | write | POST | `/weight-service/user-weight` | not-documented |
| `get_weigh_ins` | Get weigh-ins | read | GET | `/weight-service/weight/range/{start}/{end}` | not-documented |
| `get_daily_weigh_ins` | Get daily weigh-ins | read | GET | `/weight-service/weight/dayview/{date}` | not-documented |
| `delete_weigh_in` | Delete weigh-in | delete | DELETE | `/weight-service/weight/{date}/byversion/{weightPk}` | not-documented |
| `delete_weigh_ins` ★ | Delete daily weigh-ins | delete | DELETE | `/weight-service/weight/{date}/byversion/{weightPk}` | not-documented |
| `set_blood_pressure` ★ | Add blood pressure | write | POST | `/bloodpressure-service/bloodpressure` | not-documented |
| `update_blood_pressure` ★ | Update blood pressure note | write | PUT | `/bloodpressure-service/bloodpressure` | yes |
| `get_blood_pressure` | Get blood pressure range | read | GET | `/bloodpressure-service/bloodpressure/range/{start}/{end}` | not-documented |
| `delete_blood_pressure` | Delete blood pressure | delete | DELETE | `/bloodpressure-service/bloodpressure/{date}/{version}` | not-documented |
| `get_latest_weight` | Get latest weight | read | GET | `/weight-service/weight/latest` | yes |
| `get_first_weight` | Get first weight | read | GET | `/weight-service/weight/first` | yes |
| `get_daily_last_weight` | Get last weight per day | read | GET | `/weight-service/weight/daily/last` | yes |
| `get_weight_snapshot` | Get weight range snapshot | read | GET | `/weight-service/weight/daterangesnapshot` | yes |
| `get_weekly_weight` | Get weekly weight | read | GET | `/weight-service/weight/weeklyRange/{start}/{end}` | yes |
| `get_blood_pressure_day` | Get daily blood pressure | read | GET | `/bloodpressure-service/bloodpressure/dayview/{date}` | yes-empty |
| `get_daily_last_blood_pressure` | Get last blood pressure per day | read | GET | `/bloodpressure-service/bloodpressure/daily/last/{start}/{end}` | yes-empty |
| `get_weekly_blood_pressure` | Get weekly blood pressure | read | GET | `/bloodpressure-service/bloodpressure/weeklyRange/{start}/{end}` | yes-empty |

## achievements (39)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `get_personal_record` | Get personal records | read | GET | `/personalrecord-service/personalrecord/prs/{displayName}` | yes |
| `get_earned_badges` | List earned badges | read | GET | `/badge-service/badge/earned` | not-documented |
| `get_available_badges` | List available badges | read | GET | `/badge-service/badge/available` | not-documented |
| `get_in_progress_badges` ★ | List badges in progress | read | GET | `/badge-service/badge/earned` | not-documented |
| `get_goals` ★ | List goals | read | GET | `/goal-service/goal/goals` | not-documented |
| `get_personal_record_candidates` | Get personal record candidates | read | GET | `/personalrecord-service/personalrecordcandidate/{displayName}` | yes |
| `get_personal_record_types` | Get personal record types | read | GET | `/personalrecord-service/personalrecordtype/prtypes/{displayName}` | yes |
| `get_personal_records_for_activity` | Get activity personal records | read | GET | `/personalrecord-service/personalrecord/prByActivityId/{activityId}` | yes-empty |
| `get_steps_goal` | Get daily step goal | read | GET | `/wellness-service/wellness/wellness-goals/consolidated/steps/{date}` | yes |
| `get_effective_goals` | Get effective daily goals | read | GET | `/goal-service/goal/user/effective/{date}` | yes |
| `get_user_goals` | Get user wellness goals | read | GET | `/goal-service/goal/user` | yes |
| `get_weight_goal` | Get weight goal history | read | GET | `/goal-service/goal/user/effective/weightgoal/{start}/{end}` | yes-empty |
| `set_daily_goal` ★ | Set daily wellness goal | write | PUT | `/goal-service/goal/user/effective/{goalType}/{date}` | yes |
| `get_badge_attributes` | Get badge attributes | read | GET | `/badge-service/badge/attributes` | yes |
| `get_badge_detail` | Get badge detail | read | GET | `/badge-service/badge/detail/v3/{badgeId}` | yes |
| `get_latest_earned_badges` | Get latest earned badges | read | GET | `/badge-service/badge/earned/latest/{displayName}` | yes |
| `get_badges_for_activity` | Get activity badges | read | GET | `/badge-service/badge/{displayName}/earned/activity/{activityId}` | yes-empty |
| `get_badges_for_day` | Get daily badges | read | GET | `/badge-service/badge/{displayName}/earned/dailysummary/{date}` | yes-empty |
| `get_badge_detail_v2` | Get badge detail (v2) | read | GET | `/badge-service/badge/detail/v2/{badgeId}` | yes |
| `compare_badges` | Compare badges with someone | read | GET | `/badge-service/badge/compare/{userDisplayName}` | yes |
| `get_badge_leaderboard` | Get badge points leaderboard | read | GET | `/badge-service/badge/leaderboard` | yes |
| `get_earned_badge_detail` | Get earned badge detail | read | GET | `/badge-service/badge/{displayName}/earned/detail/{badgeId}` | web-app |
| `get_repeatable_badge_detail` | Get repeatable badge history | read | GET | `/badge-service/badge/{displayName}/earned/detail/repeatable/v2/{badgeId}` | web-app |
| `get_personal_records_by_type` | Get personal records by type | read | GET | `/personalrecord-service/personalrecord` | web-app |
| `get_activity_personal_record_candidates` | Get record candidates of an activity | read | GET | `/personalrecord-service/personalrecordcandidate/activity/{activityId}` | web-app |
| `add_manual_personal_record` | Add manual personal record | write | POST | `/personalrecord-service/personalrecord` | web-app |
| `set_personal_record` | Accept personal record | write | PUT | `/personalrecord-service/personalrecord/` | not-documented |
| `update_personal_record` | Edit personal record | write | PUT | `/personalrecord-service/personalrecord/{recordId}` | web-app |
| `delete_personal_record` | Delete personal record | delete | DELETE | `/personalrecord-service/personalrecord/v2/{recordId}` | not-documented |
| `dismiss_personal_record_candidate` | Dismiss record candidate | write | DELETE | `/personalrecord-service/personalrecordcandidate/v2/{candidateId}` | not-documented |
| `set_personal_record_type_visibility` | Show or hide a record type | write | PUT | `/personalrecord-service/personalrecordtype/{typeId}` | not-documented |
| `get_activity_goal` | Get activity goal | read | GET | `/goal-service/goal/goal/{goalId}` | not-documented |
| `create_activity_goal` | Create activity goal | write | POST | `/goal-service/goal/goal` | not-documented |
| `update_activity_goal` | Edit activity goal | write | PUT | `/goal-service/goal/goal/{goalId}` | not-documented |
| `delete_activity_goal` | Delete activity goal | delete | DELETE | `/goal-service/goal/goal/{goalId}` | not-documented |
| `get_current_weight_goal` | Get current weight goal | read | GET | `/goal-service/goal/user/WEIGHT_GRAMS/DAILY` | not-documented |
| `delete_user_goal` | Delete wellness goal | delete | DELETE | `/goal-service/goal/user/{userGoalPk}` | not-documented |
| `get_pushes_goal` | Get daily pushes goal | read | GET | `/wellness-service/wellness/wellness-goals/consolidated/pushes/{date}` | not-documented |
| `set_consolidated_wellness_goal` | Set wellness goal | write | PUT | `/wellness-service/wellness/wellness-goals/consolidated/{goalType}` | web-app |

## challenges (40)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `get_adhoc_challenges` | List historical ad-hoc challenges | read | GET | `/adhocchallenge-service/adHocChallenge/historical` | not-documented |
| `get_badge_challenges` | List completed badge challenges | read | GET | `/badgechallenge-service/badgeChallenge/completed` | not-documented |
| `get_available_badge_challenges` | List available badge challenges | read | GET | `/badgechallenge-service/badgeChallenge/available` | not-documented |
| `get_non_completed_badge_challenges` | List unfinished badge challenges | read | GET | `/badgechallenge-service/badgeChallenge/non-completed` | not-documented |
| `get_inprogress_virtual_challenges` | List active virtual challenges | read | GET | `/badgechallenge-service/virtualChallenge/inProgress` | not-documented |
| `get_available_virtual_challenges` | List available virtual challenges | read | GET | `/badgechallenge-service/virtualChallenge/available` | yes |
| `get_completed_virtual_challenges` | List completed virtual challenges | read | GET | `/badgechallenge-service/virtualChallenge/completed` | yes-empty |
| `get_badge_challenge` | Get badge challenge | read | GET | `/badgechallenge-service/badgeChallenge/{challengeUuid}` | no |
| `get_active_adhoc_challenges` | List active ad-hoc challenges | read | GET | `/adhocchallenge-service/adHocChallenge/nonCompleted` | yes-empty |
| `join_badge_challenge` | Join challenge | write | POST | `/badgechallenge-service/badgeChallenge/{challengeUuid}/optIn/{date}` | not-documented |
| `leave_badge_challenge` | Leave challenge | write | POST | `/badgechallenge-service/badgeChallenge/{challengeUuid}/optOut` | not-documented |
| `redeem_partner_reward` | Mark partner reward redeemed | write | PUT | `/badgechallenge-service/partnerReward/badge/{badgeId}/code/redeemed` | web-app |
| `get_adhoc_challenge` | Get friend challenge | read | GET | `/adhocchallenge-service/adHocChallenge/{challengeUuid}` | yes |
| `create_adhoc_challenge` | Create challenge with friends | write | POST | `/adhocchallenge-service/adHocChallenge` | not-documented |
| `update_adhoc_challenge` | Edit challenge with friends | write | PUT | `/adhocchallenge-service/adHocChallenge/{challengeUuid}` | web-app |
| `delete_adhoc_challenge` | Delete challenge with friends | delete | DELETE | `/adhocchallenge-service/adHocChallenge/{challengeUuid}` | not-documented |
| `leave_adhoc_challenge` | Leave challenge with friends | write | DELETE | `/adhocchallenge-service/adHocChallenge/{challengeUuid}/player/{userProfilePK}` | not-documented |
| `remove_adhoc_challenge_player` | Remove player from challenge | write | DELETE | `/adhocchallenge-service/adHocChallenge/{challengeUuid}/player/{playerProfileId}` | not-documented |
| `invite_to_adhoc_challenge` | Invite to challenge | write | POST | `/adhocchallenge-service/adHocChallenge/invite` | not-documented |
| `get_adhoc_challenge_invites` | List challenge invitations | read | GET | `/adhocchallenge-service/adHocChallenge/{challengeUuid}/invite` | yes |
| `accept_adhoc_challenge_invite` | Accept challenge invitation | write | PUT | `/adhocchallenge-service/adHocChallenge/invite/{inviteId}/accept` | not-documented |
| `decline_adhoc_challenge_invite` | Decline challenge invitation | write | PUT | `/adhocchallenge-service/adHocChallenge/invite/{inviteId}/decline` | not-documented |
| `get_group_challenges_in_progress` | List my group challenges | read | GET | `/groupchallenge-service/groupchallenge/nonCompleted` | not-documented |
| `get_group_challenge_history` | List past group challenges | read | GET | `/groupchallenge-service/groupchallenge/history/userJoined` | not-documented |
| `get_group_challenges` | List a group's challenges | read | GET | `/groupchallenge-service/group/{groupId}/groupchallenge/nonCompleted` | yes |
| `get_group_joined_challenges` | List a group's challenges I joined | read | GET | `/groupchallenge-service/group/{groupId}/groupchallenge/userJoined` | web-app |
| `get_group_challenge` | Get group challenge | read | GET | `/groupchallenge-service/groupchallenge/{challengeUuid}` | web-app |
| `get_group_challenge_players` | Get group challenge standings | read | GET | `/groupchallenge-service/groupchallenge/{challengeUuid}/players` | web-app |
| `get_group_challenge_player_count` | Count group challenge players | read | GET | `/groupchallenge-service/groupchallenge/{challengeUuid}/players/count` | web-app |
| `create_group_challenge` | Create group challenge | write | POST | `/groupchallenge-service/group/{groupId}/groupchallenge` | web-app |
| `update_group_challenge` | Edit group challenge | write | PUT | `/groupchallenge-service/group/{groupId}/groupchallenge/{challengeUuid}` | web-app |
| `delete_group_challenge` | Delete group challenge | delete | DELETE | `/groupchallenge-service/group/{groupId}/groupchallenge/{challengeUuid}` | web-app |
| `get_active_auto_challenge` | Get current automatic challenge | read | GET | `/challenge-service/challenge/active` | not-documented |
| `get_previous_auto_challenge` | Get previous automatic challenge | read | GET | `/challenge-service/challenge/previous` | not-documented |
| `get_auto_challenge` | Get automatic challenge | read | GET | `/autochallenge-service/autochallenge/{challengeId}` | web-app |
| `set_auto_challenge_participation` | Join or leave automatic step challenges | write | POST | `/userprofile-service/userprofile/optional-feature/wellness-autoleaderboard/{optAction}` | web-app |
| `get_kid_adhoc_challenges` | List kids' challenges | read | GET | `/vivokidchallenge-service/adHocChallenge/nonCompleted` | not-documented |
| `get_kid_adhoc_challenge_history` | List past kids' challenges | read | GET | `/vivokidchallenge-service/adHocChallenge/historical` | not-documented |
| `get_kid_team_challenges` | List kids' team challenges | read | GET | `/vivokidchallenge-service/teamChallenge/nonCompleted` | not-documented |
| `get_kid_team_challenge_history` | List past kids' team challenges | read | GET | `/vivokidchallenge-service/teamChallenge/historical` | not-documented |

## gear (26)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `get_gear` | Get legacy gear | read | GET | `/gear-service/gear/filterGear` | yes |
| `create_gear` ★ | Create gear | write | POST | `/gear-service/gear/v2` | not-documented |
| `get_gear_stats` | Get legacy gear stats | read | GET | `/gear-service/gear/stats/{gearUuid}` | yes |
| `get_gear_defaults` | Get legacy default gear | read | GET | `/gear-service/gear/user/{userProfileNumber}/activityTypes` | yes |
| `set_gear_default` ★ | Set legacy default gear | write | PUT | `/gear-service/gear/{gearUuid}/activityType/{activityType}/default/true` | yes |
| `set_gear_default.remove` | Remove legacy default gear | write | DELETE | `/gear-service/gear/{gearUuid}/activityType/{activityType}` | yes |
| `get_activity_gear` | Get legacy activity gear | read | GET | `/gear-service/gear/filterGear` | not-documented |
| `get_gear_activities` | Get gear activities | read | GET | `/activitylist-service/activities/{gearUuid}/gear` | yes |
| `add_gear_to_activity` | Link gear to activity | write | PUT | `/gear-service/gear/link/{gearUuid}/activity/{activityId}` | not-documented |
| `remove_gear_from_activity` | Unlink gear from activity | write | PUT | `/gear-service/gear/unlink/{gearUuid}/activity/{activityId}` | not-documented |
| `get_gear_list` | List gear v2 | read | GET | `/gear-service/gear/v2/list` | yes |
| `get_gear_details` | Get gear v2 | read | GET | `/gear-service/gear/v2/{gearUuid}` | yes |
| `set_gear_status` ★ | Set gear status | write | PUT | `/gear-service/gear/v2/{gearUuid}/status/{status}` | no |
| `update_gear` ★ | Update gear | write | PUT | `/gear-service/gear/v2/{gearUuid}` | yes |
| `delete_gear` | Delete gear | delete | DELETE | `/gear-service/gear/v2/{gearUuid}` | yes |
| `get_gear_types` | List gear types | read | GET | `/gear-service/gear/types` | yes |
| `get_user_gear_types` | List user's gear types | read | GET | `/gear-service/gear/v2/user-gear-types` | yes |
| `get_gear_make_models` | Search gear makes and models | read | GET | `/gear-service/gear/makemodels` | yes |
| `get_activity_gear_v2` | Get activity gear v2 | read | GET | `/gear-service/activity/v2/{activityId}` | yes-empty |
| `get_gear_collections` | List gear collections | read | GET | `/gear-service/collection` | yes |
| `get_gear_collection` | Get gear collection | read | GET | `/gear-service/collection/{collectionUuid}` | not-documented |
| `create_gear_collection` | Create gear collection | write | POST | `/gear-service/collection` | not-documented |
| `update_gear_collection` | Edit gear collection | write | PUT | `/gear-service/collection/{collectionUuid}` | not-documented |
| `add_gear_to_collection` | Add gear to collection | write | POST | `/gear-service/collection/{collectionUuid}/gear/{gearUuid}` | not-documented |
| `remove_gear_from_collection` | Remove gear from collection | write | DELETE | `/gear-service/collection/{collectionUuid}/gear/{gearUuid}` | not-documented |
| `delete_gear_collection` | Delete gear collection | delete | DELETE | `/gear-service/collection/{collectionUuid}` | not-documented |

## devices (39)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `get_devices` | List registered devices | read | GET | `/device-service/deviceregistration/devices` | not-documented |
| `get_device_settings` | Get device settings | read | GET | `/device-service/deviceservice/device-info/settings/{deviceId}` | not-documented |
| `get_primary_training_device` | Get primary training device | read | GET | `/web-gateway/device-info/primary-training-device` | not-documented |
| `get_device_solar_data` ★ | Get device solar data | read | GET | `/web-gateway/solar/{deviceId}/{start}/{end}` | yes |
| `get_device_alarms` ★ | List device alarms | read | GET | `/device-service/deviceservice/device-info/settings/{deviceId}` | not-documented |
| `get_device_last_used` | Get last-used device | read | GET | `/device-service/deviceservice/mylastused` | not-documented |
| `push_workout_to_device` ★ | Push workout to device | write | POST | `/device-service/devicemessage/messages` | yes |
| `get_all_devices` | List all devices | read | GET | `/device-service/deviceregistration/devices/all/{displayName}` | yes |
| `get_historical_devices` | List historical devices | read | GET | `/device-service/deviceregistration/devices/historical` | yes |
| `get_active_devices` | List active devices | read | GET | `/device-service/deviceservice/device-info/active/{displayName}` | yes |
| `get_user_device` | Get user device | read | GET | `/device-service/deviceservice/user-device/{deviceId}` | yes |
| `get_device_app_info` | Get device app information | read | GET | `/device-service/deviceservice/app-info/device/{deviceId}` | yes |
| `get_sensors` | List paired sensors | read | GET | `/device-service/sensors` | yes-empty |
| `get_device_messages` | Get device message queue | read | GET | `/device-service/devicemessage/messages` | yes |
| `get_device_displayed_activities` | Get displayed device activities | read | GET | `/devicesettings-service/device/displayed-activities/{deviceId}` | yes-empty |
| `update_device_settings` | Update device settings | write | PUT | `/device-service/deviceservice/device-info/settings/{deviceId}` | no |
| `get_device_solar_gain` | Get device solar gain | read | GET | `/device-service/devicemonitoring/solargain/{deviceId}/{start}/{end}` | yes-empty |
| `send_scheduled_workouts_to_devices` | Send scheduled workouts | write | PUT | `/workout-service/schedule/sendtodevices` | no |
| `set_primary_activity_tracker` | Set primary wearable | write | PUT | `/device-service/deviceservice/device-info/{deviceId}/primary-activity-tracker` | yes |
| `update_device_sport_settings` | Update device sport settings | write | PUT | `/device-service/deviceservice/device-info/settings/{deviceId}/sport/{sport}/subsport/{subSport}` | web-app |
| `remove_device` | Remove device from account | delete | DELETE | `/device-service/deviceregistration/device/{deviceId}` | web-app |
| `cancel_device_message` | Cancel queued device message | write | DELETE | `/device-service/devicemessage/message/{messageId}` | not-documented |
| `get_device_message_count` | Count queued device messages | read | GET | `/device-service/devicemessage/message/count` | not-documented |
| `get_user_last_used_device` | Get my last used device | read | GET | `/device-service/deviceservice/userlastused/{displayName}` | web-app |
| `get_device_model` | Get device model by part number | read | GET | `/device-service/devicelist/devices` | web-app |
| `search_device_models` | Look up device models | read | POST | `/device-service/devicelist/devices/search` | web-app |
| `get_connect_iq_app` | Get Connect IQ app | read | GET | `/device-service/deviceservice/app-info/{appId}` | web-app |
| `get_device_controls_menu_defaults` | Get default controls menu | read | GET | `/devicesettings-service/device/defaults/controls-menu/{deviceId}` | web-app |
| `get_device_sync_timestamp` | Get device last sync | read | GET | `/wellness-service/wellness/syncTimestamp/{deviceId}` | web-app |
| `get_device_wellness_info` | Get device wellness info | read | GET | `/wellness-service/wellness/deviceInfo/{deviceId}` | web-app |
| `get_device_backups` | List device backups | read | GET | `/devicebackup-service/backup` | yes |
| `get_device_backup_summary` | Get device backup summary | read | GET | `/devicebackup-service/backup/summary` | yes |
| `get_compatible_device_backups` | List backups for a device | read | GET | `/devicebackup-service/backup/{deviceId}` | web-app |
| `delete_device_backups` | Delete device backups | delete | DELETE | `/devicebackup-service/backup/{deviceId}` | web-app |
| `restore_device_backup` | Restore device backup | write | POST | `/devicebackup-service/backup/restoreDevice/{deviceId}/{backupId}` | web-app |
| `get_beta_software_availability` | Check beta software program | read | GET | `/publicbetasoftware-service/pbs/available/{deviceId}` | web-app |
| `set_beta_software_enrollment` | Join or leave beta software program | write | PUT | `/publicbetasoftware-service/pbs/{deviceId}` | web-app |
| `get_device_invited_users` | List people invited to a device | read | GET | `/invite-service/device/{deviceId}/users/invited` | web-app |
| `respond_to_device_invite` | Answer device-sharing invitation | write | PUT | `/invite-service/invite/{deviceInviteId}` | web-app |

## workouts (27)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `get_workouts` | List workouts | read | GET | `/workout-service/workouts` | yes |
| `get_workout_by_id` | Get workout | read | GET | `/workout-service/workout/{workoutId}` | not-documented |
| `delete_workout` | Delete workout | delete | DELETE | `/workout-service/workout/{workoutId}` | not-documented |
| `download_workout` | Download workout FIT | read | GET | `/workout-service/workout/FIT/{workoutId}` | not-documented |
| `upload_workout` | Upload workout | write | POST | `/workout-service/workout` | not-documented |
| `update_workout` ★ | Replace workout | write | PUT | `/workout-service/workout/{workoutId}` | not-documented |
| `upload_running_workout` ★ | Upload running workout | write | POST | `/workout-service/workout` | not-documented |
| `upload_cycling_workout` ★ | Upload cycling workout | write | POST | `/workout-service/workout` | not-documented |
| `upload_swimming_workout` ★ | Upload swimming workout | write | POST | `/workout-service/workout` | not-documented |
| `upload_strength_workout` ★ | Upload strength workout | write | POST | `/workout-service/workout` | not-documented |
| `get_scheduled_workouts` | Get scheduled workouts by month | read | GET | `/calendar-service/year/{year}/month/{month}` | not-documented |
| `get_scheduled_workout_by_id` | Get scheduled workout | read | GET | `/workout-service/schedule/{scheduledWorkoutId}` | not-documented |
| `get_next_scheduled_workout` ★ | Get next scheduled workout | read | GET | `/calendar-service/year/{year}/month/{month}` | not-documented |
| `schedule_workout` ★ | Schedule workout | write | POST | `/workout-service/schedule/{workoutId}` | not-documented |
| `unschedule_workout` | Unschedule workout | write | DELETE | `/workout-service/schedule/{scheduledWorkoutId}` | not-documented |
| `get_scheduled_workouts_by_period` | Get scheduled workouts by period | read | GET | `/workout-service/schedule/workoutScheduleByPeriod` | yes-empty |
| `get_workout_count` | Count workouts | read | GET | `/workout-service/workouts/count` | yes |
| `get_workout_sport_types` | List workout sport types | read | GET | `/workout-service/workouts/sport-types` | yes |
| `get_workout_types` | Get workout dictionaries | read | GET | `/workout-service/workout/types` | yes |
| `get_strength_benchmarks` | Get strength benchmarks | read | GET | `/workout-service/benchmarks` | yes |
| `copy_workout` ★ | Copy workout | write | POST | `/workout-service/workout/copy/{workoutId}` | yes |
| `reschedule_workout` ★ | Reschedule workout | write | PUT | `/workout-service/schedule/{scheduledWorkoutId}` | yes |
| `get_workout_sport_dictionary` | List workout sport types | read | GET | `/workout-service/workout/types/sport` | not-documented |
| `export_workout_schedule` | Export workout schedule | read | GET | `/workout-service/schedule/export/JSON` | not-documented |
| `create_strength_benchmark` | Set strength benchmark | write | POST | `/workout-service/benchmarks` | not-documented |
| `update_strength_benchmark` | Edit strength benchmark | write | PUT | `/workout-service/benchmarks/{benchmarkId}` | not-documented |
| `delete_strength_benchmark` | Delete strength benchmark | delete | DELETE | `/workout-service/benchmarks/{benchmarkId}` | not-documented |

## training (26)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `get_active_training_plans` | Get active training plans | read | GET | `/trainingplan-service/trainingplan/active-plans` | yes-empty |
| `get_training_plan_tasks` | Get training plan tasks | read | GET | `/trainingplan-service/trainingplan/tasks/{planId}` | yes |
| `search_training_plans` | Search training plans | read | POST | `/trainingplan-service/trainingplan/search` | yes |
| `schedule_training_plan` | Schedule training plan | write | GET | `/trainingplan-service/trainingplan/schedule/{planId}` | no |
| `delete_training_plan` | Delete scheduled training plan | delete | DELETE | `/trainingplan-service/trainingplan/trainingplan/{planId}` | no |
| `get_training_plans` | List training plans | read | GET | `/trainingplan-service/trainingplan/plans` | yes |
| `get_training_plan_by_id` | Get phased training plan | read | GET | `/trainingplan-service/trainingplan/phased/{planId}` | not-documented |
| `get_adaptive_training_plan_by_id` | Get adaptive training plan | read | GET | `/trainingplan-service/trainingplan/fbt-adaptive/{planId}` | not-documented |
| `create_coach_plan` | Start a Garmin Coach plan | write | POST | `/trainingplan-service/trainingplan/fbt-adaptive` | not-documented |
| `create_cycling_coach_plan` | Create phased cycling plan | write | POST | `/trainingplan-service/trainingplan/phased/cycling/trainingplan` | web-app |
| `get_training_plan` | Get training plan | read | GET | `/trainingplan-service/trainingplan/{planId}` | yes |
| `get_strength_training_plan` | Get strength training plan | read | GET | `/trainingplan-service/trainingplan/strength/{planId}` | not-documented |
| `move_training_plan_workout` | Move plan workout | write | POST | `/trainingplan-service/trainingplan/moveWorkoutTask/{planId}` | not-documented |
| `delete_training_plan_workout` | Delete plan workout | delete | DELETE | `/trainingplan-service/trainingplan/workoutTask/{planId}/{taskId}` | not-documented |
| `add_training_plan_workout` | Add workout to plan day | write | POST | `/trainingplan-service/trainingplan/addWorkoutTask/{planId}` | web-app |
| `move_training_plan_note` | Move plan note | write | POST | `/trainingplan-service/trainingplan/moveNoteTask/{planId}` | web-app |
| `delete_training_plan_note` | Delete plan note | delete | DELETE | `/trainingplan-service/trainingplan/noteTask/{planId}/{noteId}` | web-app |
| `get_coach_workout` | Get Garmin Coach workout | read | GET | `/workout-service/fbt-adaptive/{workoutUuid}` | not-documented |
| `get_coach_workout_preferences` | Get Garmin Coach workout preferences | read | GET | `/userprofile-service/userprofile/adaptive-coaching-workouts` | yes |
| `update_coach_workout_preferences` | Update Garmin Coach workout preferences | write | PUT | `/userprofile-service/userprofile/adaptive-coaching-workouts` | web-app |
| `set_coach_workout_type` | Set Garmin Coach workout type | write | PUT | `/userprofile-service/userprofile/adaptive-coaching-workout` | web-app |
| `get_coach_plan_settings` | Get Garmin Coach plan settings | read | GET | `/userprofile-service/userprofile/adaptive-coaching-plan-user-setting` | web-app |
| `update_coach_plan_settings` | Change Garmin Coach training days | write | PATCH | `/userprofile-service/userprofile/adaptive-coaching-plan-user-setting` | web-app |
| `get_training_plan_media` | Get plan articles and videos | read | GET | `/trainingcontent-service/media-content` | web-app |
| `get_training_article` | Get coaching article | read | GET | `/trainingcontent-service/cntfl/article/{articleId}` | web-app |
| `mark_training_media_seen` | Mark coaching content seen | write | PUT | `/trainingcontent-service/media-content/{mediaId}/seen` | web-app |

## calendar (28)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `get_calendar_year` | Get calendar year | read | GET | `/calendar-service/year/{year}` | yes |
| `get_calendar_week` | Get calendar week | read | GET | `/calendar-service/year/{year}/month/{month}/day/{day}/start/{firstDayOfWeek}` | yes |
| `get_calendar_events` | Get calendar events | read | GET | `/calendar-service/events` | yes |
| `get_upcoming_events` | Get upcoming events | read | GET | `/calendar-service/events/upcoming` | yes |
| `get_primary_event` | Get primary event | read | GET | `/calendar-service/event/primary` | yes |
| `get_calendar_event` | Get calendar event | read | GET | `/calendar-service/event/{eventId}` | yes |
| `create_calendar_event` | Create calendar event | write | POST | `/calendar-service/event` | no |
| `update_calendar_event` | Replace calendar event | write | PUT | `/calendar-service/event/{eventId}` | no |
| `delete_calendar_event` | Delete calendar event | delete | DELETE | `/calendar-service/event/{eventId}` | no |
| `move_calendar_item` ★ | Move calendar item | write | PUT | `/calendar-service/calendarItem/{itemType}/{itemId}/date/{date}` | no |
| `create_calendar_note` ★ | Create calendar note | write | POST | `/calendar-service/note` | yes |
| `update_calendar_note` ★ | Update calendar note | write | PUT | `/calendar-service/note/{noteId}` | yes |
| `delete_calendar_note` | Delete calendar note | delete | DELETE | `/calendar-service/note/{noteId}` | yes |
| `get_calendar_note` | Get calendar note | read | GET | `/calendar-service/note/{noteId}` | not-documented |
| `get_calendar_preferences` | Get calendar preferences | read | GET | `/calendar-service/preferences` | yes |
| `update_calendar_preferences` | Update calendar preferences | write | PUT | `/calendar-service/preferences` | not-documented |
| `get_calendar_export` | Get calendar feed | read | GET | `/calendar-service/export` | yes |
| `create_calendar_export` | Turn on calendar feed | write | POST | `/calendar-service/export` | not-documented |
| `delete_calendar_export` | Turn off calendar feed | write | DELETE | `/calendar-service/export/{exportId}` | not-documented |
| `set_event_goal` | Set race goal and priority | write | PUT | `/calendar-service/event/{eventId}/customization` | web-app |
| `clear_primary_event` | Clear primary race | write | DELETE | `/calendar-service/events/priority` | web-app |
| `get_shareable_event` | Get public race event | read | GET | `/calendar-service/event/{shareableEventUuid}/shareable` | not-documented |
| `subscribe_to_event` | Add public race to calendar | write | POST | `/calendar-service/event/{shareableEventUuid}/subscription` | web-app |
| `unsubscribe_from_event` | Remove public race from calendar | write | DELETE | `/calendar-service/event/{shareableEventUuid}/subscription` | web-app |
| `get_event_ics` | Get event as iCalendar | read | GET | `/calendar-service/event/{eventId}/shareable/ics` | web-app |
| `get_race_event_providers` | List race event providers | read | GET | `/calendar-service/race-events/providers` | not-documented |
| `get_triathlon_types` | List triathlon types | read | GET | `/calendar-service/triathlonTypes` | web-app |
| `search_race_events` | Search race events | read | GET | `/race-search/events` | web-app |

## courses (16)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `get_courses` | List courses | read | GET | `/course-service/course/owner/{displayName}` | yes-empty |
| `get_course` | Get course | read | GET | `/course-service/course/{courseId}` | no |
| `create_course` | Create course | write | POST | `/course-service/course` | no |
| `update_course` | Replace course | write | PUT | `/course-service/course/{courseId}` | no |
| `delete_course` | Delete course | delete | DELETE | `/course-service/course/{courseId}` | no |
| `download_course` | Download course as GPX | read | GET | `/course-service/course/gpx/{courseId}` | no |
| `download_course.fit` | Download course as FIT | read | GET | `/course-service/course/fit/{courseId}/0` | no |
| `import_course` | Import course | write | POST | `/course-service/course/import` | no |
| `convert_activity_to_course` | Convert activity to course | read | GET | `/course-service/course/convert/activity/{activityId}` | yes |
| `get_course_favorites` | List favorite courses | read | GET | `/course-service/course/favorites` | yes-empty |
| `set_course_favorite` ★ | Favorite course | write | POST | `/course-service/course/favorites` | no |
| `set_course_favorite.remove` | Unfavorite course | write | DELETE | `/course-service/course/favorites/course/{courseId}` | no |
| `get_pace_bands` | Get PacePro pace bands | read | GET | `/course-service/pacebands` | yes-empty |
| `get_courses.gateway` | List courses (web gateway) | read | GET | `/web-gateway/course/owner/` | not-documented |
| `get_course_elevation` | Get elevation for points | read | POST | `/course-service/course/elevation` | not-documented |
| `send_pace_band_to_device` | Send PacePro band to device | write | POST | `/course-service/pacebands/{paceBandId}/device/{deviceId}` | web-app |

## reports (3)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `request_report` | Request PDF report | write | POST | `/reportexport-service/export/init/{category}/{start}/{end}` | no |
| `get_report_status` | Get report status | read | GET | `/reportexport-service/export/reportStatus/{reportId}` | no |
| `download_report` | Download PDF report | read | GET | `/reportexport-service/export/reportContent/{reportId}` | no |

## womens-health (16)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `get_menstrual_data_for_date` | Get menstrual day view | read | GET | `/periodichealth-service/menstrualcycle/dayview/{date}` | not-documented |
| `get_menstrual_calendar_data` | Get menstrual calendar | read | GET | `/periodichealth-service/menstrualcycle/calendar/{start}/{end}` | not-documented |
| `get_menstrual_last_confirmed` | Get last confirmed menstrual cycle | read | GET | `/periodichealth-service/menstrualcycle/lastconfirmed/{date}` | not-documented |
| `get_menstrual_cycle_summary` | Get menstrual cycle summary | read | GET | `/periodichealth-service/menstrualcycle/summary/{date}` | not-documented |
| `get_menstrual_reports` | Get menstrual reports | read | GET | `/periodichealth-service/reports/menstrualcycle/{cycles}/{date}` | not-documented |
| `get_pregnancy_summary` | Get pregnancy summary | read | GET | `/periodichealth-service/menstrualcycle/pregnancysnapshot` | not-documented |
| `update_menstrual_daily_log` ★ | Replace menstrual daily log | write | POST | `/periodichealth-service/menstrualcycle/dailylog/{date}` | not-documented |
| `update_menstrual_calendar` ★ | Replace menstrual calendar | write | POST | `/periodichealth-service/menstrualcycle/calendarupdates` | not-documented |
| `init_menstrual_cycle_setup` ★ | Initialize menstrual tracking | write | POST | `/periodichealth-service/menstrualcycle/initCycleSetup` | not-documented |
| `confirm_menstrual_period_start` ★ | Confirm menstrual period | write | POST | `/periodichealth-service/menstrualcycle/{date}` | not-documented |
| `update_menstrual_settings` ★ | Update menstrual settings | write | PUT | `/userprofile-service/userprofile/user-settings` | not-documented |
| `get_menstrual_daily_log` | Get menstrual daily log | read | GET | `/periodichealth-service/menstrualcycle/dailylog/{date}` | yes-empty |
| `delete_menstrual_daily_log` | Delete menstrual daily log | delete | DELETE | `/periodichealth-service/menstrualcycle/dailylog/{date}` | not-documented |
| `get_all_pregnancies` | List pregnancies | read | GET | `/periodichealth-service/menstrualcycle/pregnancysnapshot/all` | not-documented |
| `update_pregnancy` | Edit or end pregnancy tracking | write | PUT | `/periodichealth-service/menstrualcycle/pregnancysnapshot/{dueDate}` | web-app |
| `delete_pregnancy` | Delete pregnancy | delete | DELETE | `/periodichealth-service/menstrualcycle/pregnancysnapshot/{dueDate}` | web-app |

## golf (25)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `get_golf_summary` | List golf scorecards | read | GET | `/gcs-golfcommunity/api/v2/scorecard/summary` | not-documented |
| `get_golf_scorecard` | Get golf scorecard | read | GET | `/gcs-golfcommunity/api/v2/scorecard/detail` | not-documented |
| `get_golf_shot_data` ★ | Get golf shot data | read | GET | `/gcs-golfcommunity/api/v2/shot/scorecard/{scorecardId}/hole` | not-documented |
| `get_golf_club_stats` | Get golf club statistics | read | GET | `/gcs-golfcommunity/api/v2/club/player` | not-documented |
| `get_golf_user_stats` | Get golf user statistics | read | GET | `/gcs-golfcommunity/api/v2/player/stats` | not-documented |
| `get_golf_scorecard_by_id` | Get golf scorecard by ID | read | GET | `/gcs-golfcommunity/api/v2/scorecard/{scorecardId}` | web-app |
| `update_golf_scorecard` | Edit golf scorecard | write | PATCH | `/gcs-golfcommunity/api/v2/scorecard/{scorecardId}` | web-app |
| `delete_golf_scorecard` | Delete golf scorecard | delete | DELETE | `/gcs-golfcommunity/api/v2/scorecard/{scorecardId}` | web-app |
| `update_golf_hole_shots` | Edit golf shots of a hole | write | PUT | `/gcs-golfcommunity/api/v2/shot/scorecard/{scorecardId}/hole/{holeNumber}` | web-app |
| `get_golf_club_types` | List golf club types | read | GET | `/gcs-golfcommunity/api/v2/club/types` | yes |
| `get_golf_club_flex_types` | List golf shaft flex types | read | GET | `/gcs-golfcommunity/api/v2/club/flex-types` | yes |
| `add_golf_club` | Add club to bag | write | POST | `/gcs-golfcommunity/api/v2/club` | web-app |
| `update_golf_club` | Edit or retire golf club | write | PATCH | `/gcs-golfcommunity/api/v2/club/{clubId}` | web-app |
| `delete_golf_club` | Delete golf club | delete | DELETE | `/gcs-golfcommunity/api/v2/club/{clubId}` | web-app |
| `get_golf_courses_played` | List golf courses played | read | GET | `/gcs-golfcommunity/api/v2/course-snapshot/player` | yes |
| `get_golf_course` | Get golf course | read | GET | `/gcs-golfcommunity/api/v2/course-snapshot` | yes |
| `get_golf_course_hole_shots` | Get your shots on a course | read | GET | `/gcs-golfcommunity/api/v2/shot/course-snapshot/{courseSnapshotId}/hole` | web-app |
| `get_golf_shot_stats` | Get golf shot statistics | read | GET | `/gcs-golfcommunity/api/v2/shot/stats/{shotKind}` | yes |
| `get_golf_leaderboards` | List golf leaderboards played | read | GET | `/gcs-golfcommunity/api/v2/leaderboard/player/played` | yes |
| `get_golf_leaderboard` | Get golf leaderboard | read | GET | `/gcs-golfcommunity/api/v2/leaderboard/{leaderboardId}` | web-app |
| `get_golf_leaderboard_standings` | Get golf leaderboard standings | read | GET | `/gcs-golfcommunity/api/v2/leaderboard/{leaderboardId}/standings` | web-app |
| `get_golf_tournament` | Get golf tournament | read | GET | `/gcs-golfcommunity/api/v2/tournament/{tournamentId}` | web-app |
| `get_upcoming_golf_tournaments` | List upcoming golf tournaments | read | GET | `/gcs-golfcommunity/api/v2/tournament/player/upcoming` | web-app |
| `delete_golf_tournament` | Delete golf tournament | delete | DELETE | `/gcs-golfcommunity/api/v2/tournament/{tournamentId}` | web-app |
| `get_golf_player_profile` | Get golf player profile | read | GET | `/gcs-golfcommunity/api/v2/player/profile` | web-app |

## nutrition (46)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `get_nutrition_status` | Get nutrition tracking status | read | GET | `/nutrition-service/user/nutritionCurrentStatus` | yes |
| `get_calorie_summary` | Get calorie summary | read | GET | `/nutrition-service/calorie/summary/daily` | yes |
| `get_nutrition_daily_food_log` | Get daily food log | read | GET | `/nutrition-service/food/logs/{date}` | yes |
| `get_nutrition_daily_meals` | Get daily meals | read | GET | `/nutrition-service/meals/{date}` | not-documented |
| `get_nutrition_daily_settings` | Get nutrition settings | read | GET | `/nutrition-service/settings/{date}` | not-documented |
| `search_foods` | Search foods | read | GET | `/nutrition-service/food/search` | not-documented |
| `autocomplete_foods` | Autocomplete food names | read | GET | `/nutrition-service/food/search/autocomplete` | web-app |
| `log_food` | Log food | write | PUT | `/nutrition-service/food/logs` | not-documented |
| `quick_add_food` | Quick add calories | write | PUT | `/nutrition-service/food/logs/quickAdd` | not-documented |
| `delete_food_logs` | Delete logged foods | delete | DELETE | `/nutrition-service/food/logs/{date}` | not-documented |
| `copy_or_move_food_logs` | Copy or move logged foods | write | PUT | `/nutrition-service/food/logs/bulk` | web-app |
| `get_nutrition_range` | Get nutrition for a date range | read | GET | `/nutrition-service/food/logs/range` | not-documented |
| `get_recent_foods` | Get recent foods | read | GET | `/nutrition-service/food/recent/{date}` | not-documented |
| `get_calorie_summary.weekly` | Get weekly calorie summary | read | GET | `/nutrition-service/calorie/summary/weekly` | web-app |
| `get_favorite_foods` | List favorite foods | read | GET | `/nutrition-service/favorite` | not-documented |
| `add_favorite_food` | Add favorite food | write | PUT | `/nutrition-service/favorite/food` | not-documented |
| `remove_favorite_food` | Remove favorite food | write | DELETE | `/nutrition-service/favorite/food/{foodId}` | not-documented |
| `set_custom_meal_favorite` | Favorite or unfavorite a meal | write | PUT | `/nutrition-service/favorite/meal` | web-app |
| `get_custom_foods` | List custom foods | read | GET | `/nutrition-service/customFood` | not-documented |
| `get_custom_food` | Get custom food | read | GET | `/nutrition-service/customFood` | web-app |
| `save_custom_food` | Create or update custom food | write | PUT | `/nutrition-service/customFood` | not-documented |
| `delete_custom_food` | Delete custom food | delete | DELETE | `/nutrition-service/customFood/{customFoodId}` | not-documented |
| `get_custom_food_serving_units` | List custom food serving units | read | GET | `/nutrition-service/metadata/customFoodServingUnits` | not-documented |
| `get_custom_meals` | List custom meals | read | GET | `/nutrition-service/customMeal` | web-app |
| `get_custom_meal` | Get custom meal | read | GET | `/nutrition-service/customMeal` | web-app |
| `save_custom_meal` | Create or update custom meal | write | PUT | `/nutrition-service/customMeal` | web-app |
| `delete_custom_meal` | Delete custom meal | delete | DELETE | `/nutrition-service/customMeal/{customMealId}` | web-app |
| `upload_nutrition_photo` | Add photo to custom food or meal | write | POST | `/nutrition-service/food/upload-image/{categoryType}/{itemId}` | web-app |
| `delete_nutrition_photo` | Delete photo of custom food or meal | delete | DELETE | `/nutrition-service/food/upload-image/{categoryType}/{itemId}` | web-app |
| `get_recipes` | List recipes | read | GET | `/nutrition-service/recipes` | web-app |
| `get_recipe` | Get recipe | read | GET | `/nutrition-service/recipes/{recipeId}` | web-app |
| `create_recipe` | Create recipe | write | POST | `/nutrition-service/recipes` | web-app |
| `update_recipe` | Edit recipe | write | PATCH | `/nutrition-service/recipes/{recipeId}` | web-app |
| `delete_recipe` | Delete recipe | delete | DELETE | `/nutrition-service/recipes/{recipeId}` | web-app |
| `get_meals_range` | Get meal definitions for a range | read | GET | `/nutrition-service/meals/range` | not-documented |
| `update_nutrition_meals` | Update meals and meal goals | write | PUT | `/nutrition-service/meals/{date}` | web-app |
| `update_nutrition_settings` | Update nutrition goals | write | PUT | `/nutrition-service/settings/{date}` | not-documented |
| `get_nutrition_setup_defaults` | Get nutrition setup defaults | read | GET | `/nutrition-service/metadata` | web-app |
| `get_micronutrient_guidance` | Get micronutrient guidance | read | GET | `/nutrition-service/metadata/micronutrients/guidance` | web-app |
| `get_nutrition_regions` | List food database regions | read | GET | `/nutrition-service/metadata/countriesAndLanguages` | web-app |
| `get_myfitnesspal_link` | Get MyFitnessPal link | read | GET | `/myfitnesspal-service/userAuthorization` | web-app |
| `get_myfitnesspal_user_info` | Get MyFitnessPal account | read | GET | `/myfitnesspal-service/fetchUserInfo` | web-app |
| `get_myfitnesspal_last_sync` | Get MyFitnessPal last sync | read | GET | `/myfitnesspal-service/lastSync` | web-app |
| `get_myfitnesspal_calorie_goal` | Get MyFitnessPal calorie goal | read | GET | `/myfitnesspal-service/recentCalorieGoal` | web-app |
| `sync_myfitnesspal` | Sync MyFitnessPal | write | POST | `/myfitnesspal-service/syncData/{date}` | web-app |
| `unlink_myfitnesspal` | Unlink MyFitnessPal | write | DELETE | `/myfitnesspal-service/userAuthorization` | web-app |

## graphql (1)

| Operation | What it does | Effect | Method | Path | Verified |
|---|---|---|---|---|---|
| `query_garmin_graphql` | Query Garmin GraphQL | read | POST | `/graphql-gateway/graphql` | not-documented |

★ = composite operation (friendly arguments; see `garmin_describe_operation`).
