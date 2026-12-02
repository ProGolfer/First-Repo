/* L1 server-write helpers. All Saturday writes go through SECURITY DEFINER RPCs. */
(function (global) {
  'use strict';

  function client() { return global.supabaseClient; }

  async function rpc(name, args) {
    if (!client()) throw new Error('Supabase is not connected.');
    const { data, error } = await client().rpc(name, args || {});
    if (error) throw error;
    return data;
  }

  function tokenFromStorage() {
    try {
      const cap = typeof getCaptainAccess === 'function' ? getCaptainAccess() : null;
      if (cap?.token) return cap.token;
    } catch (_) {}
    try {
      const raw = localStorage.getItem('gmg_scorekeeper_access_' + (typeof getTodayKey === 'function' ? getTodayKey() : ''));
      if (raw) {
        const data = JSON.parse(raw);
        if (data?.token) return data.token;
      }
    } catch (_) {}
    return null;
  }

  function storeScorekeeperAccess(info) {
    const date = (typeof getTodayKey === 'function' ? getTodayKey() : '');
    localStorage.setItem('gmg_scorekeeper_access_' + date, JSON.stringify({
      token: info.token,
      teamId: info.team_id,
      playerId: info.player_id,
      name: info.name,
      date
    }));
  }

  function clearScorekeeperAccess() {
    const date = (typeof getTodayKey === 'function' ? getTodayKey() : '');
    localStorage.removeItem('gmg_scorekeeper_access_' + date);
  }

  async function pickPlayer(playerId, teamId, expectedPickIndex) {
    return rpc('pick_player', {
      p_player_row_id: playerId,
      p_team_id: Number(teamId),
      p_token: tokenFromStorage(),
      p_expected_pick_index: expectedPickIndex == null ? null : Number(expectedPickIndex)
    });
  }

  async function submitRoster(teamId) {
    return rpc('submit_roster', { p_team_id: Number(teamId), p_token: tokenFromStorage() });
  }

  async function submitLiveScore(teamId, scoreData, currentHole) {
    return rpc('submit_live_score', {
      p_team_id: Number(teamId),
      p_score_data: scoreData || {},
      p_current_hole: currentHole == null ? 1 : Number(currentHole),
      p_token: tokenFromStorage()
    });
  }

  async function submitOfficialTeamScore(teamId, total, front, back) {
    return rpc('submit_official_team_score', {
      p_team_id: Number(teamId),
      p_total: total,
      p_front: front,
      p_back: back,
      p_token: tokenFromStorage()
    });
  }

  async function issueCaptainToken(teamId) {
    return rpc('admin_issue_captain_token', { p_team_id: Number(teamId) });
  }

  async function delegateScorekeeper(teamId, playerId) {
    const data = await rpc('captain_delegate_scorekeeper', {
      p_team_id: Number(teamId),
      p_player_row_id: playerId,
      p_token: tokenFromStorage()
    });
    return data;
  }

  async function revokeScorekeeper(teamId) {
    const data = await rpc('captain_revoke_scorekeeper', {
      p_team_id: Number(teamId),
      p_token: tokenFromStorage()
    });
    clearScorekeeperAccess();
    return data;
  }

  async function requestWalkup(name) {
    return rpc('request_walkup', { p_name: name });
  }

  async function finalizeRound(gameDate, rows, finalizedBy) {
    return rpc('admin_finalize_round', {
      p_game_date: gameDate,
      p_rows: rows,
      p_finalized_by: finalizedBy || 'Admin'
    });
  }

  async function resetDay(gameDate, force) {
    return rpc('admin_reset_day', {
      p_golf_date: gameDate || null,
      p_force: !!force
    });
  }

  async function updateSettings(patch) {
    return rpc('admin_update_settings', { p_patch: patch });
  }

  async function assignPlayerTeam(playerId, teamId) {
    return rpc('admin_assign_player_team', {
      p_player_row_id: playerId,
      p_team_id: teamId == null || teamId === '' ? null : Number(teamId)
    });
  }

  async function setTodayCaptain(teamId, playerId) {
    return rpc('admin_set_today_captain', {
      p_team_id: Number(teamId),
      p_player_row_id: playerId || null
    });
  }

  async function approvePlayer(playerId) {
    return rpc('admin_approve_player', { p_player_row_id: playerId });
  }

  async function removeTodayPlayer(playerId) {
    return rpc('admin_remove_today_player', { p_player_row_id: playerId });
  }

  async function notify(type, title, message, target) {
    return rpc('admin_notify', {
      p_type: type,
      p_title: title,
      p_message: message,
      p_target: target || 'admin'
    });
  }

  async function publicNotifications() {
    return rpc('public_notifications');
  }

  async function upsertPlayerProfile(playerId, patch) {
    return rpc('upsert_player_profile', { p_player_id: playerId, p_patch: patch || {} });
  }
  async function insertSpecialAward(payload) {
    return rpc('admin_insert_special_award', { p_payload: payload || {} });
  }
  async function ensureLeaguePlayer(name) {
    return rpc('admin_ensure_league_player', { p_name: name });
  }
  async function addTodayPlayer(name, teamId, isCaptain) {
    return rpc('admin_add_today_player', {
      p_name: name,
      p_team_id: teamId == null || teamId === '' ? null : Number(teamId),
      p_is_captain: !!isCaptain
    });
  }
  async function applyPlayerAssignment(playerId, teamId, asCaptain) {
    return rpc('admin_apply_player_assignment', {
      p_player_row_id: playerId,
      p_team_id: teamId == null || teamId === '' ? null : Number(teamId),
      p_as_captain: !!asCaptain
    });
  }
  async function clearPendingPlayers() { return rpc('admin_clear_pending_players'); }
  async function clearTodayPlayers() { return rpc('admin_clear_today_players'); }
  async function clearAssignments() { return rpc('admin_clear_assignments'); }
  async function clearScores(teamId) {
    return rpc('admin_clear_scores', { p_team_id: teamId == null || teamId === '' ? null : Number(teamId) });
  }
  async function setRostersSubmitted(submitted, teamIds) {
    return rpc('admin_set_rosters_submitted', {
      p_submitted: !!submitted,
      p_team_ids: teamIds && teamIds.length ? teamIds.map(Number) : null
    });
  }
  async function ensureBaseData() { return rpc('admin_ensure_base_data'); }
  async function updateHistoryRow(id, patch) {
    return rpc('admin_update_history_row', { p_id: id, p_patch: patch || {} });
  }
  async function deleteHistoryRow(id) { return rpc('admin_delete_history_row', { p_id: id }); }
  async function deleteHistoryDate(gameDate) { return rpc('admin_delete_history_date', { p_game_date: gameDate }); }
  async function restoreDailyBackup(backup) {
    return rpc('admin_restore_daily_backup', { p_backup: backup });
  }
  async function saveAnnouncement(payload, editId, notify) {
    return rpc('admin_save_announcement', {
      p_id: editId && !String(editId).startsWith('local-') ? Number(editId) : null,
      p_title: payload?.title,
      p_message: payload?.message,
      p_priority: payload?.priority || 'normal',
      p_expires_at: payload?.expires_at || null,
      p_notify: !!notify
    });
  }
  async function setAnnouncementPinned(id, pinned) {
    return rpc('admin_set_announcement_pinned', { p_id: Number(id), p_pinned: !!pinned });
  }
  async function deleteAnnouncement(id) {
    return rpc('admin_delete_announcement', { p_id: Number(id) });
  }

  global.MGC_L1 = {
    rpc, tokenFromStorage, storeScorekeeperAccess, clearScorekeeperAccess,
    pickPlayer, submitRoster, submitLiveScore, submitOfficialTeamScore,
    issueCaptainToken, delegateScorekeeper, revokeScorekeeper,
    requestWalkup, finalizeRound, resetDay, updateSettings,
    assignPlayerTeam, setTodayCaptain, approvePlayer, removeTodayPlayer,
    notify, publicNotifications,
    upsertPlayerProfile, insertSpecialAward, ensureLeaguePlayer, addTodayPlayer,
    applyPlayerAssignment, clearPendingPlayers, clearTodayPlayers, clearAssignments,
    clearScores, setRostersSubmitted, ensureBaseData, updateHistoryRow,
    deleteHistoryRow, deleteHistoryDate, restoreDailyBackup,
    saveAnnouncement, setAnnouncementPinned, deleteAnnouncement
  };
})(typeof window !== 'undefined' ? window : globalThis);
