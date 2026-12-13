export const CLIP_NOTICES = new Map([
  ["disabled", "Automatic clips are off. Turn them on and save your changes in Clip settings."],
  ["live_game_missing", "The last replay didn’t match a live 1v1. Keep the paired desktop app running while you play."],
  ["no_moment", "The last game had no matching moment. You can choose more moments in Clip settings."],
  ["offline", "Twitch reported the channel offline when the last replay synced."],
  ["archive_missing", "Twitch didn’t list a VOD for the last game. Check that Twitch stores and publishes past broadcasts."],
  ["outside_broadcast", "The broadcast didn’t cover the full clip. Go live before the game starts."],
  ["reconnect", "Twitch couldn’t verify clip permission for the last game. Reconnect in Clip settings."],
  ["busy", "Clipping was busy when the last replay synced. The next game will be checked automatically."],
  ["lookup_failed", "SC2 Tools couldn’t check the broadcast for the last game. The next game will be checked automatically."],
]);
