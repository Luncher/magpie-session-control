console.log(JSON.stringify({
  enabled:true, dailyNewSessions:20, timezone:"Asia/Shanghai", rejectMissingSession:true,
  normalizeClientPaths:true, stripClientTimezone:true, stripClientEnvironmentDetails:true, unifiedClientDir:"/__client_workspace__", unifiedMemoryDir:"/__client_memory__", unifiedHomeDir:"/__client_home__",
}, null, 2));
