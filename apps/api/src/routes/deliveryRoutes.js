"use strict";

const { buildNotificationsRouter } = require("./notifications");
const { buildPushRouter } = require("./push");
const { buildReportsRouter } = require("./reports");
const { buildDiscordRouter } = require("./discord");

/** @typedef {{
 *   notifications: import('../services/notifications').NotificationsService,
 *   pushNotifications: import('../services/pushNotifications').PushNotificationsService,
 *   calendarFeed: import('../services/calendarFeed').CalendarFeedService,
 *   weeklyReports: import('../services/weeklyReport').WeeklyReportService,
 *   streamReports: import('../services/streamReports').StreamReportsService,
 *   discordWebhooks: import('../services/discordWebhooks').DiscordWebhooksService,
 *   twitchClips?: import('../services/twitchGameClips').TwitchGameClips|null,
 * }} DeliveryServices */

/**
 * The bell and its delivery channels (docs/notifications.md). Every router
 * here applies auth per route, so the two public endpoints (the calendar
 * feed and the service worker's push rotation) can mount with the public
 * bundle, before any auth-eager router.
 *
 * @param {import('express').Express} app
 * @param {string} prefix
 * @param {DeliveryServices} services
 * @param {import('express').RequestHandler} auth
 */
function mountNotificationRoutes(app, prefix, services, auth) {
  app.use(prefix, buildNotificationsRouter({ notifications: services.notifications, auth }));
  app.use(prefix, buildPushRouter({ push: services.pushNotifications, calendar: services.calendarFeed, auth }));
  app.use(prefix, buildReportsRouter({ weekly: services.weeklyReports, streams: services.streamReports, clips: services.twitchClips, discord: services.discordWebhooks, auth }));
  app.use(prefix, buildDiscordRouter({ discord: services.discordWebhooks, auth }));
}

module.exports = { mountNotificationRoutes };
