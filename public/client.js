const socket = io();

// ── Local state ────────────────────────────────────────────────────────────────
let myId        = null;
let myName      = null;
let currentRoom = null;
let cambioState = null;
let isConnected = false;

// Client-side voluntary hide after initial peek (server still tracks knownTo).
let locallyHiddenSlots = new Set();

// Card currently drawn this turn, awaiting discard or swap.
let localDrawnCard = null;

// True when Swap button was clicked and player is selecting a hand slot.
let swapMode = false;

// Tracks the current action the player is performing.
// null | { type, step, data: {} }
let pendingAction = null;

// Action type currently in progress (for turn indicator hint, shown to everyone).
let activeActionType  = null;
let activeActionActor = null;

// Match-discard mode (§3.5).
// 'off' | 'choose-card' | 'choose-give'
let matchMode = 'off';
// Stores the opponent's card selected in step 1 of an opponent match.
let matchOpponentTarget = null; // { targetId, targetSlot }

// Broadcast highlight: which cards are being targeted by the current action.
// Clears after the turn following the action ends (2 turn:advance events).
let actionBroadcast = null; // { actorId, type, targets: [{playerId, slot}] }
let actionBroadcastTurnCount = 0;

// Game log — entries appended on action:broadcast, match, and cambio events.
let gameLog    = [];
let logVisible = false;

// True while the player has clicked "Call Cambio" but not yet confirmed or cancelled.
let cambioConfirmPending = false;

const GAME_LABELS  = { cambio: 'Cambio', 'un-solitaire': 'Un-Solitaire', 'five-suits': 'Five Suits' };
const SUIT_SYMBOLS = { hearts: '♥', diamonds: '♦', clubs: '♣', spades: '♠' };
const RED_SUITS    = new Set(['hearts', 'diamonds']);
const TOAST_DURATION_MS = 2800; // how long a non-sticky toast stays visible

const ACTION_LABELS = {
  peek:              'Peek',
  spy:               'Spy',
  'blind-swap':      'Blind Swap',
  'look-swap':       'Look & Swap',
  'look-swap-peek':  'Look & Swap',
  swap:              'Swap',
};
const ACTION_TURN_HINTS = {
  peek:         'peeking at their own card',
  spy:          'spying on a player',
  'blind-swap': 'doing a blind swap',
  'look-swap':  'looking at an opponent\'s card',
};

// ── DOM refs ───────────────────────────────────────────────────────────────────
const connectionStatus = document.getElementById('connection-status');
const gotoCreateBtn    = document.getElementById('goto-create-btn');
const gotoJoinBtn      = document.getElementById('goto-join-btn');

const backFromName     = document.getElementById('back-from-name');
const nameForm         = document.getElementById('name-form');
const nameInput        = document.getElementById('name-input');
const nameError        = document.getElementById('name-error');
const nameScreenHeading  = document.getElementById('name-screen-heading');
const nameScreenSubtitle = document.getElementById('name-screen-subtitle');
const nameSubmitBtn    = document.getElementById('name-submit-btn');

const backFromJoin     = document.getElementById('back-from-join');
const roomsList        = document.getElementById('rooms-list');
const joinCodeInput    = document.getElementById('join-code-input');
const joinCodeBtn      = document.getElementById('join-code-btn');
const joinError        = document.getElementById('join-error');

let pendingRoomAction = null; // { type: 'create' } | { type: 'join', code: 'XXXX' }

const roomCodeDisplay  = document.getElementById('room-code-display');
const lobbyStatus      = document.getElementById('lobby-status');
const playerList       = document.getElementById('player-list');
const gameOptions      = document.querySelectorAll('.game-option');
const hostNote         = document.getElementById('host-note');
const startBtn         = document.getElementById('start-btn');
const leaveBtn         = document.getElementById('leave-btn');

const gameTitle        = document.getElementById('game-title');
const gameInfo         = document.getElementById('game-info');
const backBtn          = document.getElementById('back-btn');
const cambioBoard      = document.getElementById('cambio-board');
const genericGameInfo  = document.getElementById('generic-game-info');

// Action panel
const actionPanel          = document.getElementById('action-panel');
const actionLabelEl        = document.getElementById('action-label');
const actionInstruction    = document.getElementById('action-instruction');
const actionResultArea     = document.getElementById('action-result-area');
const actionResultCard     = document.getElementById('action-result-card');
const actionResultText     = document.getElementById('action-result-text');
const actionLookSwapBtn    = document.getElementById('action-look-swap-btn');
const actionLookSwapSkip   = document.getElementById('action-look-swap-skip-btn');
const actionDoneBtn        = document.getElementById('action-done-btn');
const actionSkipBtn        = document.getElementById('action-skip-btn');
const callCambioBtn        = document.getElementById('call-cambio-btn');
const cambioConfirmEl      = document.getElementById('cambio-confirm');
const confirmCambioBtn     = document.getElementById('confirm-cambio-btn');
const undoCambioBtn        = document.getElementById('undo-cambio-btn');

// Match row
const matchRow             = document.getElementById('match-row');
const matchModeText        = document.getElementById('match-mode-text');
const matchBtn             = document.getElementById('match-btn');

// Resolution
const resolutionOverlay    = document.getElementById('resolution-overlay');
const resolutionTitle      = document.getElementById('resolution-title');
const resolutionSubtitle   = document.getElementById('resolution-subtitle');
const resolutionRecord     = document.getElementById('resolution-record');
const resolutionPlayers    = document.getElementById('resolution-players');
const playAgainBtn         = document.getElementById('play-again-btn');

function getUSRecord() {
  try { const r = JSON.parse(localStorage.getItem('us_record') || '{}'); return { wins: r.wins || 0, losses: r.losses || 0 }; }
  catch { return { wins: 0, losses: 0 }; }
}
function recordUSResult(result) {
  const r = getUSRecord();
  if (result === 'win') r.wins++; else r.losses++;
  localStorage.setItem('us_record', JSON.stringify(r));
  return r;
}

const usUndoBtn            = document.getElementById('us-undo-btn');

// Toast
const toastEl              = document.getElementById('toast');
let toastTimer    = null;
let toastIsSticky = false; // sticky toasts persist until turn:advance clears them

// ── Screen helper ──────────────────────────────────────────────────────────────
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.add('hidden'));
  document.getElementById(id).classList.remove('hidden');
}
function showError(el, msg) { el.textContent = msg; el.classList.remove('hidden'); }
function clearError(el)     { el.textContent = ''; el.classList.add('hidden'); }

function showToast(msg, type = '', sticky = false) {
  clearTimeout(toastTimer);
  toastIsSticky = sticky;
  toastEl.textContent = msg;
  toastEl.className   = `toast${type ? ' ' + type : ''}${sticky ? ' action-msg' : ''}`;
  toastEl.classList.remove('hidden');
  if (!sticky) {
    toastTimer = setTimeout(() => { toastEl.classList.add('hidden'); toastIsSticky = false; }, TOAST_DURATION_MS);
  }
}

// ── Connection ─────────────────────────────────────────────────────────────────
socket.on('connect', () => {
  myId = socket.id; isConnected = true;
  connectionStatus.textContent = 'Connected';
  connectionStatus.className = 'status-badge connected';
  gotoCreateBtn.disabled = false; gotoJoinBtn.disabled = false;
  if (currentRoom && usMyId) {
    socket.emit('us:rejoin', { code: currentRoom, oldId: usMyId });
  }
  if (currentRoom && fsMyId) {
    socket.emit('fs:rejoin', { code: currentRoom, oldId: fsMyId });
  }
});
socket.on('disconnect', () => {
  isConnected = false;
  connectionStatus.textContent = 'Disconnected';
  connectionStatus.className = 'status-badge disconnected';
  gotoCreateBtn.disabled = true; gotoJoinBtn.disabled = true;
});

// ── Name screen helpers ────────────────────────────────────────────────────────
function showNameScreen(action) {
  pendingRoomAction = action;
  clearError(nameError);
  nameInput.value = '';
  if (action.type === 'create') {
    nameScreenHeading.textContent  = 'Create a Room';
    nameScreenSubtitle.textContent = 'Choose a name to display to other players.';
    nameSubmitBtn.textContent      = 'Create Room';
  } else {
    nameScreenHeading.textContent  = 'Join Room ' + action.code;
    nameScreenSubtitle.textContent = 'Choose a name to display to other players.';
    nameSubmitBtn.textContent      = 'Join Room';
  }
  showScreen('name-screen');
  nameInput.focus();
}

// ── Home navigation ────────────────────────────────────────────────────────────
gotoCreateBtn.addEventListener('click', () => showNameScreen({ type: 'create' }));
gotoJoinBtn.addEventListener('click',   () => { clearError(joinError); showScreen('join-screen'); socket.emit('rooms:get'); });
backFromName.addEventListener('click',  () => {
  if (pendingRoomAction?.type === 'join') showScreen('join-screen');
  else showScreen('home-screen');
});
backFromJoin.addEventListener('click',  () => showScreen('home-screen'));

// ── Name form submit (handles both create and join) ────────────────────────────
nameForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const name = nameInput.value.trim();
  if (!name) { showError(nameError, 'Please enter your name.'); return; }
  clearError(nameError);
  if (pendingRoomAction?.type === 'create') {
    socket.emit('room:create', { name });
  } else if (pendingRoomAction?.type === 'join') {
    socket.emit('room:join', { name, code: pendingRoomAction.code });
  }
});
socket.on('room:created', ({ code, playerId, name }) => {
  myId = playerId; myName = name; currentRoom = code;
  roomCodeDisplay.textContent = code; showScreen('lobby-screen');
});
socket.on('room:joined', ({ code, playerId, name }) => {
  myId = playerId; myName = name; currentRoom = code;
  roomCodeDisplay.textContent = code; showScreen('lobby-screen');
});
socket.on('room:error', ({ message }) => {
  showError(nameError, message);
});

// ── Join room ──────────────────────────────────────────────────────────────────
function goToNameForJoin(code) {
  clearError(joinError);
  showNameScreen({ type: 'join', code });
}
roomsList.addEventListener('click', (e) => {
  const btn = e.target.closest('.room-join-btn');
  if (btn) goToNameForJoin(btn.dataset.code);
});
joinCodeInput.addEventListener('input', () => { joinCodeInput.value = joinCodeInput.value.toUpperCase(); });
joinCodeBtn.addEventListener('click', () => {
  const code = joinCodeInput.value.trim().toUpperCase();
  if (code.length !== 4) { showError(joinError, 'Room code must be 4 letters.'); return; }
  goToNameForJoin(code);
});

// ── Live room list ─────────────────────────────────────────────────────────────
socket.on('rooms:list', (openRooms) => {
  if (openRooms.length === 0) { roomsList.innerHTML = '<p class="rooms-empty">No open rooms yet.</p>'; return; }
  roomsList.innerHTML = openRooms.map(r => `
    <div class="room-item">
      <span class="room-code-label">${r.code}</span>
      <div class="room-details">
        <span class="room-game">${GAME_LABELS[r.game] ?? r.game}</span>
        <span class="room-players">${r.playerCount} / ${r.maxPlayers} players</span>
      </div>
      <button class="room-join-btn" data-code="${r.code}">Join</button>
    </div>`).join('');
});

// ── Average play-time per game genre ─────────────────────────────────────────────
let gameAverages = {};

function formatAvgMs(ms) {
  const totalSec = Math.round(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  if (m === 0) return `${s}s`;
  if (s === 0) return `${m} min`;
  return `${m}m ${s}s`;
}

function renderGameAverages() {
  document.querySelectorAll('.game-avg').forEach(el => {
    const stat = gameAverages[el.dataset.avgFor];
    el.textContent = stat && stat.avgMs != null
      ? `avg game: ${formatAvgMs(stat.avgMs)}`
      : 'no games yet';
  });
}

socket.on('stats:averages', (avgs) => {
  gameAverages = avgs || {};
  renderGameAverages();
});

// ── Lobby ──────────────────────────────────────────────────────────────────────
socket.on('room:update', ({ hostId, players, game, canStart }) => {
  const isHost = myId === hostId;
  lobbyStatus.textContent = players.length === 1 ? 'Waiting for at least one more player…' : `${players.length} players in lobby`;
  playerList.innerHTML = players.map(p => `
    <li class="${p.id === myId ? 'you' : ''}">
      <span class="dot"></span>
      <span>${escapeHtml(p.name)}${p.id === myId ? ' (you)' : ''}${p.id === hostId ? ' ★' : ''}</span>
    </li>`).join('');
  gameOptions.forEach(btn => { btn.classList.toggle('active', btn.dataset.game === game); btn.disabled = !isHost; });
  hostNote.classList.toggle('hidden', isHost);
  startBtn.disabled = !canStart || !isHost;
});
gameOptions.forEach(btn => { btn.addEventListener('click', () => { socket.emit('room:selectGame', { code: currentRoom, game: btn.dataset.game }); }); });
startBtn.addEventListener('click', () => { socket.emit('room:start', { code: currentRoom }); });
leaveBtn.addEventListener('click', () => { socket.disconnect(); socket.connect(); currentRoom = null; showScreen('home-screen'); });

// ── Game state reset ───────────────────────────────────────────────────────────
function resetGameState() {
  locallyHiddenSlots  = new Set();
  localDrawnCard      = null;
  swapMode            = false;
  pendingAction       = null;
  activeActionType    = null;
  activeActionActor   = null;
  matchMode           = 'off';
  matchOpponentTarget = null;
  actionBroadcast          = null;
  actionBroadcastTurnCount = 0;
  gameLog                  = [];
  logVisible               = false;
  clearTimeout(toastTimer);
  toastIsSticky = false;
  toastEl.classList.add('hidden');
  cambioConfirmPending = false;
}

const usBoard = document.getElementById('unsolitaire-board');

// ── Un-Solitaire state ─────────────────────────────────────────────────────────
let usState        = null; // latest view from server
let usPlayerOrder  = [];   // [{id, name}, ...]
let usMyId         = null;
let usOriginalHand = [];   // deal order — sort indices always reference this, never the server-reordered hand
let usSortOrder    = [];   // permutation of usOriginalHand indices
let usSelected     = null; // { type: 'tableau'|'hand'|'discard', colIndex?, cardIndex? }
let usDragSrc      = null; // { colIdx, cardIdx } during tableau drag
let usSortSelected = new Set(); // srcIdx values shift-selected during the sort phase
let usSortDragGroup = null;     // srcIdx values being dragged together (sort phase)

// ── Five Suits state ───────────────────────────────────────────────────────────
let fsState       = null;
let fsMyId        = null;
let fsPlayerOrder = [];
let fsSelected    = new Set(); // ORIGINAL hand indices currently selected
let fsSortMode    = 'rank';    // 'rank' | 'suit' | 'manual'
let fsHandMap     = [];        // sorted display order → original hand index
let fsLayMode     = false;     // true while the player is laying down sets
let fsStagedSets  = [];        // array of arrays of original hand indices, staged client-side
let fsManualSig   = null;      // manual drag order, as card signatures (used when fsSortMode === 'manual')
let fsPendingAutoSet = null;   // { setIdxs, discardIdx } offered by the auto-set prompt, or null

const FS_SUIT_SYMBOLS = { spades: '♠', hearts: '♥', clubs: '♣', diamonds: '♦', stars: '★', joker: '★' };
const FS_RANKS = ['3','4','5','6','7','8','9','10','J','Q','K'];
const FS_SUITS = ['spades','hearts','clubs','diamonds','stars'];

const fsBoardEl = document.getElementById('fivesuits-board');

const SUIT_SYMBOLS_US = { hearts: '♥', diamonds: '♦', clubs: '♣', spades: '♠' };
const RED_SUITS_US    = new Set(['hearts', 'diamonds']);
const RANKS_US        = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'];

function canStackOnTableau(card, targetCard) {
  if (!targetCard) return card.rank === 'K';
  if (RANKS_US.indexOf(card.rank) !== RANKS_US.indexOf(targetCard.rank) - 1) return false;
  return RED_SUITS_US.has(card.suit) !== RED_SUITS_US.has(targetCard.suit);
}

function canPlaceOnFoundation(card, foundationPile) {
  if (foundationPile.length === 0) return card.rank === 'A';
  return card.suit === foundationPile.at(-1).suit &&
    RANKS_US.indexOf(card.rank) === RANKS_US.indexOf(foundationPile.at(-1).rank) + 1;
}

// ── Game started ───────────────────────────────────────────────────────────────
socket.on('game:started', (payload) => {
  if (payload.game === 'cambio') {
    cambioState = payload;
    resetGameState();
    cambioBoard.classList.remove('hidden');
    usBoard.classList.add('hidden');
    fsBoardEl.classList.add('hidden');
    genericGameInfo.classList.add('hidden');
    resolutionOverlay.classList.add('hidden');
    document.body.classList.remove('is-unsolitaire');
    logToggleBtn.classList.remove('hidden');
    usUndoBtn.classList.add('hidden');
    renderCambioBoard();
  } else if (payload.game === 'un-solitaire') {
    usState        = payload;
    usMyId         = payload.myId;
    usPlayerOrder  = payload.playerOrder ?? [];
    usOriginalHand = [...payload.myHand];
    usSortOrder    = payload.myHand.map((_, i) => i);
    usSelected     = null;
    usDragSrc      = null;
    usDragSrcIdx   = null;
    usSortSelected = new Set();
    usSortDragGroup = null;
    cambioBoard.classList.add('hidden');
    usBoard.classList.remove('hidden');
    fsBoardEl.classList.add('hidden');
    genericGameInfo.classList.add('hidden');
    resolutionOverlay.classList.add('hidden');
    document.body.classList.add('is-unsolitaire');
    logToggleBtn.classList.add('hidden');
    usUndoBtn.classList.remove('hidden');
    renderUSBoard();
  } else if (payload.game === 'five-suits') {
    console.log('[FS] game:started received — fsPlayers:', payload.fsPlayers, 'myId:', payload.myId, 'myHand:', payload.myHand?.length, 'playerOrder:', payload.playerOrder);
    fsState       = payload;
    fsMyId        = payload.myId;
    fsPlayerOrder = payload.fsPlayers ?? [];
    fsSelected    = new Set();
    fsSortMode    = 'rank';
    fsHandMap     = [];
    fsManualSig   = null;
    fsLayMode     = false;
    fsStagedSets  = [];
    cambioBoard.classList.add('hidden');
    usBoard.classList.add('hidden');
    fsBoardEl.classList.remove('hidden');
    genericGameInfo.classList.add('hidden');
    resolutionOverlay.classList.add('hidden');
    document.getElementById('fs-round-end-overlay').classList.add('hidden');
    document.getElementById('fs-scores-overlay').classList.add('hidden');
    document.body.classList.remove('is-unsolitaire');
    logToggleBtn.classList.remove('hidden');
    usUndoBtn.classList.add('hidden');
    try { renderFSBoard(); } catch (err) { console.error('[FS] renderFSBoard threw:', err); }
  } else {
    cambioBoard.classList.add('hidden');
    usBoard.classList.add('hidden');
    fsBoardEl.classList.add('hidden');
    genericGameInfo.classList.remove('hidden');
    gameTitle.textContent = GAME_LABELS[payload.game] ?? payload.game;
    gameInfo.textContent  = `Players: ${(payload.players ?? []).map(p => p.name).join(', ')}`;
  }
  showScreen('game-screen');
});

// ── Peek phase ─────────────────────────────────────────────────────────────────
document.getElementById('done-peeking-btn').addEventListener('click', () => {
  locallyHiddenSlots.add(2); locallyHiddenSlots.add(3);
  document.getElementById('done-peeking-btn').classList.add('hidden');
  document.getElementById('peek-wait-text').classList.remove('hidden');
  renderMyHand();
  socket.emit('playerReady', { code: currentRoom });
});
socket.on('beginTurns', ({ currentTurnId }) => {
  cambioState.phase = 'playing'; cambioState.currentTurnId = currentTurnId;
  document.getElementById('done-peeking-btn').classList.add('hidden');
  document.getElementById('peek-wait-text').classList.add('hidden');
  renderCambioBoard();
});

// ── Draw from deck ─────────────────────────────────────────────────────────────
document.getElementById('draw-pile-el').addEventListener('click', () => {
  if (!['playing', 'final-round'].includes(cambioState?.phase)) return;
  if (cambioState.currentTurnId !== myId) return;
  if (localDrawnCard || pendingAction || matchMode !== 'off') return;
  socket.emit('deck:draw', { code: currentRoom });
});
socket.on('card:drawn', ({ card }) => {
  localDrawnCard = card;
  renderDrawnArea();
  document.getElementById('draw-pile-el').classList.add('inactive');
});
socket.on('deck:update', ({ drawPileCount }) => {
  cambioState.drawPileCount = drawPileCount;
  document.getElementById('draw-pile-count').textContent = `${drawPileCount} left`;
});

// ── Drawn card actions ─────────────────────────────────────────────────────────
document.getElementById('discard-drawn-btn').addEventListener('click', () => {
  if (!localDrawnCard) return;
  socket.emit('draw:discard', { code: currentRoom });
  localDrawnCard = null; swapMode = false;
  renderDrawnArea(); renderMyHand();
  document.getElementById('draw-pile-el').classList.remove('inactive');
});
document.getElementById('swap-drawn-btn').addEventListener('click', () => {
  swapMode = !swapMode;
  const btn = document.getElementById('swap-drawn-btn');
  btn.textContent = swapMode ? 'Cancel' : 'Swap';
  btn.classList.toggle('active', swapMode);
  renderMyHand();
});

// ── Hand card clicks ───────────────────────────────────────────────────────────
document.getElementById('my-hand').addEventListener('click', (e) => {
  const card = e.target.closest('.card[data-slot]');
  if (!card) return;
  if (card.classList.contains('empty-slot')) return;
  const slotIndex = parseInt(card.dataset.slot, 10);

  // Swap mode: swap drawn card into this slot.
  if (swapMode && localDrawnCard) {
    socket.emit('draw:swap', { code: currentRoom, slotIndex });
    locallyHiddenSlots.delete(slotIndex);
    localDrawnCard = null; swapMode = false;
    renderDrawnArea(); renderMyHand();
    document.getElementById('draw-pile-el').classList.remove('inactive');
    return;
  }

  // Match mode — give own card to opponent (step 2 of opponent match).
  if (matchMode === 'choose-give' && matchOpponentTarget) {
    socket.emit('match:opponent', { code: currentRoom, ...matchOpponentTarget, mySlot: slotIndex });
    exitMatchMode();
    return;
  }

  // Match mode — self match (clicking own card).
  if (matchMode === 'choose-card') {
    socket.emit('match:self', { code: currentRoom, slotIndex });
    exitMatchMode();
    return;
  }

  // Action mode: peek, blind-swap step 1, or look-swap swap step.
  if (!pendingAction) return;
  if (pendingAction.type === 'peek' && pendingAction.step === 'choose-card') {
    socket.emit('action:peek', { code: currentRoom, slotIndex });
    pendingAction = null; activeActionType = null; activeActionActor = null;
    renderActionPanel(); return;
  }
  if (pendingAction.type === 'blind-swap' && pendingAction.step === 'choose-first') {
    pendingAction.data.card1 = { playerId: myId, slot: slotIndex };
    pendingAction.step = 'choose-second';
    renderActionPanel(); return;
  }
  if (pendingAction.type === 'blind-swap' && pendingAction.step === 'choose-second') {
    const card1 = pendingAction.data.card1;
    const card2 = { playerId: myId, slot: slotIndex };
    if (card1.playerId === card2.playerId && card1.slot === card2.slot) return;
    socket.emit('action:blind-swap', { code: currentRoom, card1, card2 });
    pendingAction = null; activeActionType = null; activeActionActor = null;
    renderActionPanel(); return;
  }
  if (pendingAction.type === 'look-swap' && pendingAction.step === 'choose-own-for-swap') {
    socket.emit('action:look-swap-decide', { code: currentRoom, mySlot: slotIndex });
    pendingAction = null; activeActionType = null; activeActionActor = null;
    renderActionPanel(); return;
  }
});

// ── Opponent card clicks ───────────────────────────────────────────────────────
document.getElementById('opponents-area').addEventListener('click', (e) => {
  const card     = e.target.closest('.card[data-slot]');
  if (!card) return;
  if (card.classList.contains('empty-slot')) return;
  const opponent = e.target.closest('[data-player-id]');
  if (!opponent) return;
  const targetId  = opponent.dataset.playerId;
  const slotIndex = parseInt(card.dataset.slot, 10);

  // Match mode — select opponent's card (step 1 of opponent match).
  if (matchMode === 'choose-card') {
    matchOpponentTarget = { targetId, targetSlot: slotIndex };
    matchMode = 'choose-give';
    renderMatchRow(); renderMyHand();
    return;
  }

  // Action mode.
  if (!pendingAction) return;
  if (pendingAction.type === 'spy' && pendingAction.step === 'choose-target') {
    socket.emit('action:spy', { code: currentRoom, targetId, slotIndex });
    pendingAction = null; activeActionType = null; activeActionActor = null;
    renderActionPanel(); return;
  }
  if (pendingAction.type === 'blind-swap' && pendingAction.step === 'choose-first') {
    pendingAction.data.card1 = { playerId: targetId, slot: slotIndex };
    pendingAction.step = 'choose-second';
    renderActionPanel(); return;
  }
  if (pendingAction.type === 'blind-swap' && pendingAction.step === 'choose-second') {
    const card1 = pendingAction.data.card1;
    const card2 = { playerId: targetId, slot: slotIndex };
    if (card1.playerId === card2.playerId && card1.slot === card2.slot) return;
    socket.emit('action:blind-swap', { code: currentRoom, card1, card2 });
    pendingAction = null; activeActionType = null; activeActionActor = null;
    renderActionPanel(); return;
  }
  if (pendingAction.type === 'look-swap' && pendingAction.step === 'choose-target') {
    socket.emit('action:look-swap-peek', { code: currentRoom, targetId, slotIndex });
    return;
  }
});

// ── Match button ───────────────────────────────────────────────────────────────
matchBtn.addEventListener('click', () => {
  if (matchMode !== 'off') { exitMatchMode(); return; }
  if (localDrawnCard || pendingAction) return; // can't match while holding a card or during action
  matchMode = 'choose-card';
  matchOpponentTarget = null;
  renderMatchRow(); renderMyHand(); renderCambioBoard();
});

function exitMatchMode() {
  matchMode = 'off'; matchOpponentTarget = null;
  renderMatchRow(); renderMyHand(); renderCambioBoard();
}

// ── Match socket events ────────────────────────────────────────────────────────
socket.on('match:success', ({ playerId, targetId, discardTop, drawPileCount, opponentHandSizes, seenUpdates }) => {
  cambioState.discardTop    = discardTop;
  cambioState.drawPileCount = drawPileCount;
  if (opponentHandSizes) mergeOpponentHandSizes(opponentHandSizes);
  applySeenUpdates(seenUpdates);
  const name       = cambioState.playerOrder.find(p => p.id === playerId)?.name ?? '?';
  const targetName = targetId ? (cambioState.playerOrder.find(p => p.id === targetId)?.name ?? '?') : null;
  const msg     = playerId === myId ? 'Match! Card discarded.' : `${escapeHtml(name)} matched a card!`;
  const logMsg  = targetId
    ? `${escapeHtml(name)} matched one of ${escapeHtml(targetName)}'s cards`
    : `${escapeHtml(name)} matched their own card`;
  addLogEntry(logMsg);
  showToast(msg, 'success');
  renderCambioBoard();
});

socket.on('match:penalty', ({ playerId, drawPileCount, opponentHandSizes, seenUpdates }) => {
  cambioState.drawPileCount = drawPileCount;
  if (opponentHandSizes) mergeOpponentHandSizes(opponentHandSizes);
  applySeenUpdates(seenUpdates);
  const name = cambioState.playerOrder.find(p => p.id === playerId)?.name ?? '?';
  const msg  = playerId === myId ? 'Wrong match — penalty card added!' : `${escapeHtml(name)} bad match — penalty!`;
  addLogEntry(`${escapeHtml(name)} mismatch — penalty card added`);
  showToast(msg, 'penalty');
  renderCambioBoard();
});

// Propagate null (empty tombstone) slot data to observers so they render empty slots correctly.
function applySeenUpdates(seenUpdates) {
  if (!seenUpdates) return;
  if (!cambioState.opponentsSeen) cambioState.opponentsSeen = {};
  for (const [id, seen] of Object.entries(seenUpdates)) {
    if (id !== myId) cambioState.opponentsSeen[id] = seen;
  }
}

// Update the client's opponentHandSizes map; keeps opponentsSeen arrays in sync by trimming/padding.
function mergeOpponentHandSizes(sizes) {
  if (!cambioState.opponentHandSizes) cambioState.opponentHandSizes = {};
  for (const [id, size] of Object.entries(sizes)) {
    cambioState.opponentHandSizes[id] = size;
    // Trim or pad the seen-booleans array to match the new hand size.
    if (cambioState.opponentsSeen?.[id]) {
      while (cambioState.opponentsSeen[id].length > size) cambioState.opponentsSeen[id].pop();
      while (cambioState.opponentsSeen[id].length < size) cambioState.opponentsSeen[id].push(false);
    }
  }
}

// ── Action panel button handlers ───────────────────────────────────────────────
actionSkipBtn.addEventListener('click', () => {
  socket.emit('action:skip', { code: currentRoom });
  pendingAction = null; activeActionType = null; activeActionActor = null;
  renderActionPanel();
});
actionDoneBtn.addEventListener('click', () => {
  pendingAction = null; activeActionType = null; activeActionActor = null;
  socket.emit('action:done', { code: currentRoom });
  renderActionPanel(); renderCambioBoard();
});
actionLookSwapBtn.addEventListener('click', () => {
  pendingAction.step = 'choose-own-for-swap'; renderActionPanel();
});
actionLookSwapSkip.addEventListener('click', () => {
  socket.emit('action:look-swap-decide', { code: currentRoom, mySlot: -1 });
  pendingAction = null; activeActionType = null; activeActionActor = null;
  renderActionPanel();
});

// ── Action socket events ───────────────────────────────────────────────────────
const ACTION_PRESENT = {
  peek:         'is peeking at one of their cards',
  spy:          'is about to spy on a card',
  'blind-swap': 'is doing a blind swap',
  'look-swap':  'is about to look & swap',
};

socket.on('action:required', ({ type, actingPlayerId, discardTop, drawPileCount }) => {
  cambioState.discardTop = discardTop; cambioState.drawPileCount = drawPileCount;
  activeActionType = type; activeActionActor = actingPlayerId;
  if (actingPlayerId !== myId) {
    const name = escapeHtml(cambioState?.playerOrder.find(p => p.id === actingPlayerId)?.name ?? '?');
    showToast(`${name} ${ACTION_PRESENT[type] ?? 'is taking an action'}`, '', true);
  }
  if (actingPlayerId === myId) {
    pendingAction = {
      type, data: {},
      step: type === 'peek' ? 'choose-card' : type === 'spy' ? 'choose-target' : type === 'blind-swap' ? 'choose-first' : 'choose-target',
    };
  }
  renderCambioBoard(); renderActionPanel();
});

socket.on('action:peek-result', ({ card, slotIndex }) => {
  actionLabelEl.textContent     = 'Peek';
  actionInstruction.textContent = `Your card ${slotIndex + 1}:`;
  actionResultCard.innerHTML    = renderCard(card);
  actionResultText.textContent  = 'Memorise it, then tap Done.';
  actionResultArea.classList.remove('hidden');
  actionSkipBtn.classList.add('hidden'); actionDoneBtn.classList.remove('hidden');
  actionLookSwapBtn.classList.add('hidden'); actionLookSwapSkip.classList.add('hidden');
  actionPanel.classList.remove('hidden');
  // Store slotIndex so Done can hide the card again.
  pendingAction = { type: 'peek', step: 'showing-result', data: { slotIndex } };
});

socket.on('action:spy-result', ({ card, targetName, slotIndex }) => {
  actionLabelEl.textContent     = 'Spy';
  actionInstruction.textContent = `${escapeHtml(targetName)}'s card ${slotIndex + 1}:`;
  actionResultCard.innerHTML    = renderCard(card);
  actionResultText.textContent  = '';
  actionResultArea.classList.remove('hidden');
  actionSkipBtn.classList.add('hidden'); actionDoneBtn.classList.remove('hidden');
  actionLookSwapBtn.classList.add('hidden'); actionLookSwapSkip.classList.add('hidden');
  actionPanel.classList.remove('hidden');
  pendingAction = { type: 'spy', step: 'showing-result', data: {} };
});

function buildActionBroadcastMsg(actorId, type, targets) {
  const actorName = escapeHtml(cambioState?.playerOrder.find(p => p.id === actorId)?.name ?? '?');
  function cardOf(playerId) {
    if (playerId === myId)    return 'your card';
    if (playerId === actorId) return 'their card';
    const n = cambioState?.playerOrder.find(p => p.id === playerId)?.name ?? '?';
    return `${escapeHtml(n)}'s card`;
  }
  switch (type) {
    case 'peek':
      return `${actorName} is peeking at their card ${(targets[0]?.slot ?? 0) + 1}`;
    case 'spy':
    case 'look-swap-peek': {
      const t = targets[0];
      if (!t) return `${actorName} is peeking at a card`;
      const whose = t.playerId === myId ? 'one of YOUR cards' : cardOf(t.playerId);
      return `${actorName} is peeking at ${whose}`;
    }
    case 'blind-swap': {
      if (targets.length < 2) return `${actorName} swapped two cards`;
      return `${actorName} swapped ${cardOf(targets[0].playerId)} with ${cardOf(targets[1].playerId)}`;
    }
    case 'look-swap': {
      const opp = targets.find(t => t.playerId !== actorId);
      if (!opp) return `${actorName} swapped cards`;
      const whose = opp.playerId === myId ? 'YOUR card' : cardOf(opp.playerId);
      return `${actorName} swapped ${whose} with their own`;
    }
    case 'swap':
      return `${actorName} swapped their drawn card into slot ${(targets[0]?.slot ?? 0) + 1}`;
    default:
      return `${actorName}: ${ACTION_LABELS[type] ?? type}`;
  }
}

// Shown to ALL players — highlights targeted cards until the turn after it ends.
socket.on('action:broadcast', ({ actorId, type, targets }) => {
  actionBroadcast = { actorId, type, targets };
  actionBroadcastTurnCount = 0;
  const msg = buildActionBroadcastMsg(actorId, type, targets);
  addLogEntry(msg);
  if (actorId !== myId) showToast(msg, '', true);
  renderCambioBoard();
});

socket.on('action:look-swap-reveal', ({ card, targetName, slotIndex }) => {
  actionLabelEl.textContent     = 'Look & Swap';
  actionInstruction.textContent = `${escapeHtml(targetName)}'s card ${slotIndex + 1}:`;
  actionResultCard.innerHTML    = renderCard(card);
  actionResultText.textContent  = 'Swap it with one of your cards, or skip.';
  actionResultArea.classList.remove('hidden');
  actionSkipBtn.classList.add('hidden'); actionDoneBtn.classList.add('hidden');
  actionLookSwapBtn.classList.remove('hidden'); actionLookSwapSkip.classList.remove('hidden');
  actionPanel.classList.remove('hidden');
  if (pendingAction) pendingAction.step = 'showing-reveal';
  renderMyHand();
});

// ── Cambio called ──────────────────────────────────────────────────────────────
socket.on('cambio:called', ({ callerId, callerName }) => {
  cambioState.phase = 'final-round'; cambioState.cambioCallerId = callerId;
  const phaseEl = document.getElementById('phase-label');
  phaseEl.textContent = `${escapeHtml(callerName)} called Cambio — final round!`;
  phaseEl.classList.remove('hidden');
  addLogEntry(`${escapeHtml(callerName)} called Cambio!`);
  cambioConfirmPending = false;
  renderCambioBoard();
});
callCambioBtn.addEventListener('click', () => {
  cambioConfirmPending = true;
  renderMyHand();
});
confirmCambioBtn.addEventListener('click', () => {
  cambioConfirmPending = false;
  socket.emit('room:cambio', { code: currentRoom });
  renderMyHand();
});
undoCambioBtn.addEventListener('click', () => {
  cambioConfirmPending = false;
  renderMyHand();
});

// ── Turn progression ───────────────────────────────────────────────────────────
socket.on('turn:advance', ({ discardTop, currentTurnId, drawPileCount }) => {
  cambioState.discardTop = discardTop; cambioState.currentTurnId = currentTurnId; cambioState.drawPileCount = drawPileCount;
  if (pendingAction?.step !== 'showing-result' && pendingAction?.step !== 'showing-reveal') {
    activeActionType = null; activeActionActor = null;
  }
  // Clear any persistent action message now that the turn has moved on.
  if (toastIsSticky) {
    clearTimeout(toastTimer);
    toastEl.classList.add('hidden');
    toastIsSticky = false;
  }
  // Keep action highlight through the next player's full turn, then clear.
  actionBroadcastTurnCount++;
  if (actionBroadcastTurnCount >= 2) {
    actionBroadcast = null;
    actionBroadcastTurnCount = 0;
  }
  renderCambioBoard();
});
socket.on('hand:update', ({ hand }) => {
  cambioState.hand = hand; renderMyHand();
});

// ── Resolution ─────────────────────────────────────────────────────────────────
socket.on('game:over', ({ hands, scores, playerOrder, cambioCallerId, callerPenalty, winnerId }) => {
  resolutionTitle.textContent = 'Game Over';
  resolutionRecord.textContent = '';
  const winnerName = playerOrder.find(p => p.id === winnerId)?.name ?? '?';
  const callerName = playerOrder.find(p => p.id === cambioCallerId)?.name ?? null;
  resolutionSubtitle.textContent = callerPenalty > 0
    ? `${escapeHtml(callerName)} called Cambio but didn't win — +${callerPenalty} penalty!`
    : callerName ? `${escapeHtml(callerName)} called Cambio.` : '';
  resolutionPlayers.innerHTML = playerOrder.map(p => {
    const hand    = (hands[p.id] ?? []).map(c => renderCard(c)).join('');
    const penalty = p.id === cambioCallerId && callerPenalty > 0 ? `<p class="resolution-penalty">+${callerPenalty} Cambio penalty</p>` : '';
    return `
      <div class="resolution-player">
        <p class="resolution-player-name">
          ${escapeHtml(p.name)}${p.id === myId ? ' (you)' : ''}
          ${p.id === winnerId ? '<span class="winner-badge">Winner!</span>' : ''}
        </p>
        <div class="resolution-hand">${hand}</div>
        <p class="resolution-score">Score: ${scores[p.id]}</p>
        ${penalty}
      </div>`;
  }).join('');
  resolutionOverlay.classList.remove('hidden');
});
playAgainBtn.addEventListener('click', () => { socket.emit('room:restart', { code: currentRoom }); });

// ── Back to menu ───────────────────────────────────────────────────────────────
backBtn.addEventListener('click', () => { socket.disconnect(); socket.connect(); currentRoom = null; showScreen('home-screen'); });

const logToggleBtn = document.getElementById('log-toggle-btn');
logToggleBtn.addEventListener('click', () => {
  logVisible = !logVisible;
  logToggleBtn.textContent = logVisible ? 'Hide Log' : 'Log';
  logToggleBtn.classList.toggle('active', logVisible);
  renderGameLog();
});

// ── Cambio rendering ───────────────────────────────────────────────────────────

function addLogEntry(msg) {
  gameLog.push(msg);
  if (gameLog.length > 60) gameLog.shift();
  renderGameLog();
}

function renderGameLog() {
  const logPanel   = document.getElementById('game-log-panel');
  const logContent = document.getElementById('game-log-content');
  if (!logPanel || !logContent) return;
  logPanel.classList.toggle('hidden', !logVisible);
  logContent.innerHTML = gameLog.length === 0
    ? '<p class="log-empty">No actions yet.</p>'
    : gameLog.slice().reverse().map(e => `<p class="log-entry">${escapeHtml(e)}</p>`).join('');
}

function renderCard(card, slotIndex = -1, extraClass = '') {
  const slotAttr = slotIndex >= 0 ? ` data-slot="${slotIndex}"` : '';
  if (!card) {
    return `<div class="card face-down${extraClass}"${slotAttr}>
      <div class="card-back-inner"></div>
    </div>`;
  }
  const colorClass = RED_SUITS.has(card.suit) ? 'red' : 'black';
  const sym = SUIT_SYMBOLS[card.suit];
  return `<div class="card face-up ${colorClass}${extraClass}"${slotAttr}>
    <span class="card-tl">${card.rank}<br>${sym}</span>
    <span class="card-suit">${sym}</span>
    <span class="card-br">${card.rank}<br>${sym}</span>
  </div>`;
}

function isMyCardActionTarget() {
  if (!pendingAction) return false;
  if (pendingAction.type === 'peek' && pendingAction.step === 'choose-card') return true;
  if (pendingAction.type === 'blind-swap' && (pendingAction.step === 'choose-first' || pendingAction.step === 'choose-second')) return true;
  if (pendingAction.type === 'look-swap'  && pendingAction.step === 'choose-own-for-swap') return true;
  return false;
}

function isOpponentCardActionTarget(opponentId, slotIndex) {
  if (!pendingAction) return false;
  if (pendingAction.type === 'spy'        && pendingAction.step === 'choose-target') return true;
  if (pendingAction.type === 'blind-swap' && (pendingAction.step === 'choose-first' || pendingAction.step === 'choose-second')) return true;
  if (pendingAction.type === 'look-swap'  && pendingAction.step === 'choose-target') return true;
  return false;
}

function isActionBroadcastTarget(playerId, slot) {
  if (!actionBroadcast) return false;
  return actionBroadcast.targets.some(t => t.playerId === playerId && t.slot === slot);
}

function renderMyHand() {
  const { hand, phase } = cambioState;
  document.getElementById('my-hand').innerHTML = hand.map((card, i) => {
    if (card?.empty) return `<div class="card empty-slot" data-slot="${i}"></div>`;
    // Cards are only face-up during the initial peek phase; always face-down after.
    const visible = phase === 'peek' && card && !locallyHiddenSlots.has(i);
    let extra = '';
    if (swapMode && localDrawnCard)             extra = ' swappable';
    else if (matchMode === 'choose-give')        extra = ' match-give';
    else if (matchMode === 'choose-card')        extra = ' match-target';
    else if (isMyCardActionTarget(i))            extra = ' action-target';
    else if (isActionBroadcastTarget(myId, i))  extra = ' action-highlight';
    return renderCard(visible ? card : null, i, extra);
  }).join('');

  const donePeekingBtn = document.getElementById('done-peeking-btn');
  const peekWaitText   = document.getElementById('peek-wait-text');
  const handLabel      = document.getElementById('hand-label-text');
  const playerNotReady = phase === 'peek' && !locallyHiddenSlots.has(2);
  donePeekingBtn.classList.toggle('hidden', !playerNotReady);
  peekWaitText.classList.toggle('hidden', !(phase === 'peek' && locallyHiddenSlots.has(2)));
  handLabel.textContent = phase === 'peek' && !locallyHiddenSlots.has(2) ? 'Your Cards — bottom row peeked' : 'Your Cards';

  const isMyTurn   = cambioState.currentTurnId === myId;
  const canCallCambio = phase === 'playing' && isMyTurn && !localDrawnCard && !pendingAction && matchMode === 'off';
  callCambioBtn.classList.toggle('hidden', !canCallCambio || cambioConfirmPending);
  cambioConfirmEl.classList.toggle('hidden', !cambioConfirmPending);
}

function renderDrawnArea() {
  const area = document.getElementById('drawn-card-area');
  if (!localDrawnCard || cambioState?.currentTurnId !== myId) {
    area.classList.add('hidden');
    const swapBtn = document.getElementById('swap-drawn-btn');
    swapBtn.textContent = 'Swap'; swapBtn.classList.remove('active');
    return;
  }
  area.classList.remove('hidden');
  document.getElementById('drawn-card-display').innerHTML = renderCard(localDrawnCard);
}

function renderMatchRow() {
  const phase = cambioState?.phase;
  const active = ['playing', 'final-round'].includes(phase);
  matchRow.classList.toggle('hidden', !active);
  if (!active) return;
  matchBtn.textContent = matchMode !== 'off' ? 'Cancel' : 'Match Discard';
  matchBtn.classList.toggle('active', matchMode !== 'off');
  if (matchMode === 'choose-card') {
    matchModeText.textContent = 'Click one of your cards or an opponent\'s card to match the discard.';
  } else if (matchMode === 'choose-give') {
    matchModeText.textContent = 'Now click one of your cards to give to the opponent.';
  } else {
    matchModeText.textContent = '';
  }
}

function renderActionPanel() {
  if (!pendingAction || pendingAction.step === 'showing-result' || pendingAction.step === 'showing-reveal') {
    if (!pendingAction) actionPanel.classList.add('hidden');
    renderMyHand();
    return;
  }
  actionPanel.classList.remove('hidden');
  actionResultArea.classList.add('hidden');
  actionDoneBtn.classList.add('hidden');
  actionLookSwapBtn.classList.add('hidden');
  actionLookSwapSkip.classList.add('hidden');
  actionSkipBtn.classList.remove('hidden');
  actionLabelEl.textContent = ACTION_LABELS[pendingAction.type] ?? pendingAction.type;
  switch (pendingAction.type) {
    case 'peek':       actionInstruction.textContent = 'Click one of your face-down cards to peek at it.'; break;
    case 'spy':        actionInstruction.textContent = 'Click any face-down card of an opponent to spy on it.'; break;
    case 'blind-swap': actionInstruction.textContent = pendingAction.step === 'choose-first'
        ? 'Choose any card to swap (yours or an opponent\'s).' : 'Now choose a second card to swap with it.'; break;
    case 'look-swap':  actionInstruction.textContent = pendingAction.step === 'choose-own-for-swap'
        ? 'Choose one of your cards to swap.' : 'Click an opponent\'s face-down card to look at it.'; break;
  }
  renderMyHand();
}

function renderCambioBoard() {
  if (!cambioState) return;
  const { discardTop, drawPileCount, playerOrder, myIndex, currentTurnId, phase } = cambioState;
  const isMyTurn = currentTurnId === myId;

  // Turn indicator.
  const turnEl = document.getElementById('turn-indicator');
  if (phase === 'peek') {
    turnEl.textContent = 'Initial Peek'; turnEl.className = 'turn-indicator';
  } else {
    const currentName = playerOrder.find(p => p.id === currentTurnId)?.name ?? '?';
    const hint = activeActionType && activeActionActor
      ? (activeActionActor === myId ? `, ${ACTION_LABELS[activeActionType]}` : `, ${ACTION_TURN_HINTS[activeActionType]}`)
      : '';
    turnEl.textContent = isMyTurn ? `Your turn${hint || ' — draw a card'}` : `${escapeHtml(currentName)}'s turn${hint}`;
    turnEl.className = `turn-indicator${isMyTurn ? ' my-turn' : ''}`;
  }

  // Phase label.
  const phaseEl = document.getElementById('phase-label');
  if (phase === 'peek') {
    phaseEl.textContent = 'Look at your bottom 2 cards, then click Done Peeking.';
    phaseEl.classList.remove('hidden');
  } else if (phase === 'final-round') {
    phaseEl.classList.remove('hidden'); // banner set via cambio:called, don't overwrite
  } else {
    phaseEl.classList.add('hidden');
  }

  // Draw pile.
  const drawPileEl = document.getElementById('draw-pile-el');
  const drawable   = ['playing', 'final-round'].includes(phase) && isMyTurn && !localDrawnCard && !pendingAction && matchMode === 'off';
  drawPileEl.classList.toggle('drawable', drawable);

  // Opponents — use opponentHandSizes if available, fall back to opponentsSeen length.
  const opponents = playerOrder.filter((_, i) => i !== myIndex);
  document.getElementById('opponents-area').innerHTML = opponents.map(p => {
    const seenSlots  = cambioState.opponentsSeen?.[p.id] ?? [];
    const handSize   = cambioState.opponentHandSizes?.[p.id] ?? seenSlots.length;
    // Preserve null (empty tombstone slot) — don't coerce to false.
    const normSeen   = Array.from({ length: handSize }, (_, i) => {
      const v = seenSlots[i]; return v === undefined ? false : v;
    });
    // Flip display order for 4-card hands so the opponent's "bottom" row appears at top.
    // 180° table rotation: slot 0 (my top-left) appears at opponent's bottom-right, etc.
    const order = handSize === 4 ? [3, 2, 1, 0] : Array.from({ length: handSize }, (_, i) => i);
    const cardHtml = order.map(i => {
      if (normSeen[i] === null) return `<div class="card empty-slot" data-slot="${i}"></div>`;
      let extra = isOpponentCardActionTarget(p.id, i) ? ' action-target' : '';
      if (matchMode === 'choose-card' && !extra)          extra = ' match-target';
      if (!extra && isActionBroadcastTarget(p.id, i))    extra = ' action-highlight';
      return renderCard(null, i, extra);
    }).join('');
    return `
      <div class="opponent${p.id === currentTurnId ? ' active-turn' : ''}" data-player-id="${p.id}">
        <p class="opponent-name">${escapeHtml(p.name)}</p>
        <div class="opponent-cards">${cardHtml}</div>
      </div>`;
  }).join('');

  document.getElementById('draw-pile-count').textContent = `${drawPileCount} left`;
  document.getElementById('discard-pile-card').innerHTML = renderCard(discardTop);

  renderMyHand();
  renderDrawnArea();
  renderMatchRow();
  renderActionPanel();
}

// ════════════════════════════════════════════════════════════════════════════════
// ── Un-Solitaire ─────────────────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════════

socket.on('us:rejoined', ({ newId }) => {
  const oldId = usMyId;
  usMyId = newId;
  usPlayerOrder = usPlayerOrder.map(p => p.id === oldId ? { ...p, id: newId } : p);
  renderUSBoard();
});

socket.on('us:state', (view) => {
  usState = { ...usState, ...view };
  renderUSBoard();
});

socket.on('us:game-over', ({ result, givenUpBy }) => {
  if (!usState) return;
  usState.phase = 'resolution';
  const record = recordUSResult(result);
  if (result === 'win') {
    resolutionTitle.textContent = 'You Win!';
    resolutionSubtitle.textContent = 'You built all four suits — well played!';
  } else {
    resolutionTitle.textContent = 'Game Over';
    const quitter = usPlayerOrder.find(p => p.id === givenUpBy)?.name ?? '?';
    resolutionSubtitle.textContent = `${escapeHtml(quitter)} gave up.`;
  }
  resolutionRecord.textContent = `Record: ${record.wins}W – ${record.losses}L`;
  resolutionPlayers.innerHTML = '';
  resolutionOverlay.classList.remove('hidden');
});

// ── Give Up button ─────────────────────────────────────────────────────────────
document.getElementById('us-give-up-btn').addEventListener('click', () => {
  socket.emit('us:give-up', { code: currentRoom });
});

document.getElementById('us-autocomplete-btn').addEventListener('click', () => {
  socket.emit('us:auto-complete', { code: currentRoom });
});

usUndoBtn.addEventListener('click', () => {
  usUndoBtn.disabled = true; // prevent spam; re-enabled by renderUSBoard if history remains
  socket.emit('us:undo', { code: currentRoom });
});

// ── Sort-ready button ──────────────────────────────────────────────────────────
document.getElementById('us-sort-ready-btn').addEventListener('click', () => {
  if (!usState) return;
  const btn = document.getElementById('us-sort-ready-btn');
  btn.disabled = true;
  // Commit current drag order to server
  socket.emit('us:reorder-hand', { code: currentRoom, order: usSortOrder });
  socket.emit('us:sort-ready',   { code: currentRoom });
});

// ── Render helpers ─────────────────────────────────────────────────────────────
function usCardHtml(card, extraClass = '', extraAttrs = '') {
  if (!card) return '';
  const sym   = SUIT_SYMBOLS_US[card.suit] ?? card.suit[0];
  const color = RED_SUITS_US.has(card.suit) ? 'red' : 'black';
  return `<div class="us-col-card face-up ${color}${extraClass ? ' ' + extraClass : ''}" ${extraAttrs}>
    <span class="us-card-tl">${card.rank}<br>${sym}</span>
    <span class="us-card-suit">${sym}</span>
    <span class="us-card-br">${card.rank}<br>${sym}</span>
  </div>`;
}

function usFaceDownHtml(extraClass = '') {
  return `<div class="us-col-card face-down${extraClass ? ' ' + extraClass : ''}">
    <div class="us-card-back"></div>
  </div>`;
}

// ── Main render ────────────────────────────────────────────────────────────────
function renderUSBoard() {
  if (!usState) return;
  const { tableau, foundations, myHand, myDiscard,
          partnerHandSize, partnerDiscard,
          currentTurnId, phase, sortingReadyIds, hasDrawnThisTurn, historySize } = usState;
  usUndoBtn.disabled = !historySize || phase !== 'playing';
  const isMyTurn   = currentTurnId === usMyId;
  const partnerObj = usPlayerOrder.find(p => p.id !== usMyId);
  const myObj      = usPlayerOrder.find(p => p.id === usMyId);

  // Hand section (sorting) vs draw pile in dock (playing)
  const handSection      = document.getElementById('us-hand-section');
  const pileArea         = document.getElementById('us-hand-pile-area');
  const sortHintEl       = document.getElementById('us-sort-hint');
  const sortReadyBtnEl   = document.getElementById('us-sort-ready-btn');
  const partnerReadyText = document.getElementById('us-partner-ready-text');
  document.body.classList.toggle('is-sorting', phase === 'sorting');

  if (phase === 'sorting') {
    handSection.classList.remove('hidden');
    pileArea.classList.add('hidden');
    document.getElementById('us-hand-count').textContent = myHand.length;
    sortHintEl.classList.remove('hidden');
    sortReadyBtnEl.classList.remove('hidden');
    sortReadyBtnEl.disabled = (sortingReadyIds ?? []).includes(usMyId);
    const partnerReady = (sortingReadyIds ?? []).some(id => id !== usMyId);
    partnerReadyText.classList.toggle('hidden', !partnerReady);
    renderUSSortingHand();
  } else {
    handSection.classList.add('hidden');
    pileArea.classList.remove('hidden');
    document.getElementById('us-hand-pile-count').textContent = myHand.length;
    const pileDisplay = document.getElementById('us-hand-pile');
    if (myHand.length > 0) {
      const n   = Math.min(myHand.length, 3);
      const sel = usSelected?.type === 'hand' ? ' selected' : '';
      pileDisplay.innerHTML = `<div class="us-hand-pile-wrap${sel}">${
        Array.from({length: n}, (_, i) => {
          const off = (n - 1 - i) * 3;
          return `<div class="us-hand-pile-card" style="left:${off}px;top:${off}px;z-index:${i}"></div>`;
        }).join('')
      }</div>`;
      const pileWrap = pileDisplay.querySelector('.us-hand-pile-wrap');
      if (hasDrawnThisTurn) pileWrap.classList.add('drawn-this-turn');
      pileWrap.addEventListener('click', () => {
        if (!isMyTurn || phase !== 'playing' || hasDrawnThisTurn) return;
        socket.emit('us:draw-to-discard', { code: currentRoom });
      });
    } else {
      pileDisplay.innerHTML = '<div class="us-col-empty" style="width:52px;height:74px"></div>';
    }
  }

  // Foundations
  const foundationOrder = ['hearts', 'diamonds', 'clubs', 'spades'];
  const foundEl = document.getElementById('us-foundations');
  foundEl.innerHTML = foundationOrder.map(suit => {
    const pile  = foundations[suit] ?? [];
    const top   = pile.at(-1);
    const sym   = SUIT_SYMBOLS_US[suit];
    const isSel = usSelected?.type === 'foundation' && usSelected.suit === suit;
    const inner = top ? usCardHtml(top, isSel ? 'selected' : '', 'draggable="true"') : `<span>${sym}</span>`;
    return `<div class="us-foundation-slot${top ? ' has-card' : ''}" data-suit="${suit}">${inner}</div>`;
  }).join('');

  // Tableau
  const CARD_OVERLAP = 28;
  const selCol      = usSelected?.type === 'tableau' ? usSelected.colIndex  : -1;
  const selCardIdx  = usSelected?.type === 'tableau' ? usSelected.cardIndex : -1;
  let stackBottom = null;
  if (usSelected?.type === 'tableau')    stackBottom = tableau[selCol]?.[selCardIdx] ?? null;
  else if (usSelected?.type === 'foundation') stackBottom = foundations[usSelected.suit]?.at(-1) ?? null;
  else if (usSelected?.type === 'discard')    stackBottom = myDiscard?.at(-1) ?? null;
  else if (usSelected?.type === 'hand')       stackBottom = myHand?.[0] ?? null;

  const tableauEl = document.getElementById('us-tableau');
  tableauEl.innerHTML = tableau.map((col, colIdx) => {
    const colTop         = col.length > 0 ? col.at(-1) : null;
    const isDropTarget   = stackBottom !== null
                           && (usSelected?.type !== 'tableau' || colIdx !== selCol)
                           && canStackOnTableau(stackBottom, colTop);
    const totalHeight    = col.length === 0 ? 74 : 74 + (col.length - 1) * CARD_OVERLAP;

    const cards = col.map((card, cardIdx) => {
      const top       = cardIdx * CARD_OVERLAP;
      const inStack   = selCol === colIdx && cardIdx >= selCardIdx && selCardIdx >= 0;
      const isDropTop = isDropTarget && cardIdx === col.length - 1;
      const extraCls  = inStack ? ' selected' : isDropTop ? ' drop-valid' : '';
      if (card.faceUp) {
        const sym   = SUIT_SYMBOLS_US[card.suit];
        const color = RED_SUITS_US.has(card.suit) ? 'red' : 'black';
        return `<div class="us-col-card face-up ${color}${extraCls}"
                     draggable="true"
                     style="top:${top}px"
                     data-col="${colIdx}" data-card="${cardIdx}">
          <span class="us-card-tl">${card.rank}<br>${sym}</span>
          <span class="us-card-suit">${sym}</span>
        </div>`;
      } else {
        return `<div class="us-col-card face-down" style="top:${top}px"
                     data-col="${colIdx}" data-card="${cardIdx}">
          <div class="us-card-back"></div>
        </div>`;
      }
    }).join('');

    const emptySlot = `<div class="us-col-empty${isDropTarget ? ' droppable' : ''}" data-col="${colIdx}"></div>`;
    return `<div class="us-column" data-col="${colIdx}">
      <div class="us-column-cards" style="height:${totalHeight}px">
        ${col.length === 0 ? emptySlot : cards}
      </div>
    </div>`;
  }).join('');

  // My dock
  const myDockLabel = document.getElementById('us-dock-mine-label');
  myDockLabel.textContent = myObj ? escapeHtml(myObj.name) + ' (You)' : 'You';
  myDockLabel.className = 'us-dock-label' + (isMyTurn ? ' my-turn' : '');
  document.getElementById('us-dock-mine').classList.toggle('active-turn', isMyTurn);

  document.getElementById('us-discard-count').textContent = myDiscard.length;
  const myDiscardDisplay = document.getElementById('us-my-discard');
  if (myDiscard.length > 0) {
    myDiscardDisplay.innerHTML = usCardHtml(myDiscard.at(-1), usSelected?.type === 'discard' ? 'selected' : '', 'draggable="true"');
  } else {
    myDiscardDisplay.innerHTML = '<div class="us-col-empty"></div>';
  }

  document.getElementById('us-end-turn-btn').classList.toggle('hidden', !isMyTurn || phase !== 'playing' || (!hasDrawnThisTurn && myHand.length > 0));

  const canAutoComplete = phase === 'playing'
    && myHand.length === 0
    && (myDiscard?.length ?? 0) === 0
    && partnerHandSize === 0
    && (partnerDiscard?.length ?? 0) === 0
    && tableau.every(col => col.every(card => card.faceUp));
  document.getElementById('us-autocomplete-btn').classList.toggle('hidden', !canAutoComplete);

  // Partner dock
  const partnerDockLabel = document.getElementById('us-dock-partner-label');
  partnerDockLabel.textContent = partnerObj ? escapeHtml(partnerObj.name) : 'Partner';
  partnerDockLabel.className = 'us-dock-label' + (!isMyTurn && phase === 'playing' ? ' my-turn' : '');

  document.getElementById('us-partner-hand-count').textContent = partnerHandSize;
  const partnerHandDisplay = document.getElementById('us-partner-hand-display');
  if (partnerHandSize > 0) {
    partnerHandDisplay.innerHTML = usFaceDownHtml();
  } else {
    partnerHandDisplay.innerHTML = '<div class="us-col-empty"></div>';
  }

  document.getElementById('us-partner-discard-count').textContent = partnerDiscard.length;
  const partnerDiscardDisplay = document.getElementById('us-partner-discard');
  if (partnerDiscard.length > 0) {
    partnerDiscardDisplay.innerHTML = usCardHtml(partnerDiscard.at(-1));
  } else {
    partnerDiscardDisplay.innerHTML = '<div class="us-col-empty"></div>';
  }
}

// ── Sorting-hand drag-and-drop ─────────────────────────────────────────────────
let usDragSrcIdx = null;
let usSortHandAbort = null; // AbortController for sorting-hand container listeners

function renderUSSortingHand() {
  if (!usState) return;
  const container = document.getElementById('us-hand-row');
  const hand = usOriginalHand;

  container.innerHTML = usSortOrder.map((srcIdx, pos) => {
    const card  = hand[srcIdx];
    const sym   = SUIT_SYMBOLS_US[card.suit];
    const color = RED_SUITS_US.has(card.suit) ? 'red' : 'black';
    const sel   = usSortSelected.has(srcIdx) ? ' selected' : '';
    return `<div class="us-sorting-card ${color}${sel}" draggable="true" data-pos="${pos}">
      <span class="us-card-tl">${card.rank}<br>${sym}</span>
      <span class="us-card-suit">${sym}</span>
    </div>`;
  }).join('');

  let insertPos = null;

  function getInsertPos(e) {
    const cards = [...container.querySelectorAll('.us-sorting-card')];
    if (cards.length === 0) return 0;
    // Group into rows by similar top value
    const rows = [];
    for (const card of cards) {
      const r = card.getBoundingClientRect();
      const row = rows.find(ro => Math.abs(ro.top - r.top) < 5);
      if (row) { row.cards.push(card); row.bottom = Math.max(row.bottom, r.bottom); }
      else rows.push({ top: r.top, bottom: r.bottom, cards: [card] });
    }
    // Find the row the cursor is on or nearest to
    let bestRow = rows[0], bestDist = Infinity;
    for (const row of rows) {
      const d = Math.max(0, row.top - e.clientY, e.clientY - row.bottom);
      if (d < bestDist) { bestDist = d; bestRow = row; }
    }
    // Horizontal insertion within that row
    const firstIdx = cards.indexOf(bestRow.cards[0]);
    for (let i = 0; i < bestRow.cards.length; i++) {
      const r = bestRow.cards[i].getBoundingClientRect();
      if (e.clientX < r.left + r.width / 2) return firstIdx + i;
    }
    return cards.indexOf(bestRow.cards[bestRow.cards.length - 1]) + 1;
  }

  function showIndicator(pos) {
    if (pos === insertPos) return;
    insertPos = pos;
    let ind = container.querySelector('.us-drop-indicator');
    if (!ind) {
      ind = document.createElement('div');
      ind.className = 'us-drop-indicator';
      container.appendChild(ind);
    }
    const cards = [...container.querySelectorAll('.us-sorting-card')];
    const cRect = container.getBoundingClientRect();
    let x, r;
    if (pos < cards.length) {
      r = cards[pos].getBoundingClientRect();
      x = r.left - cRect.left - 2;
    } else if (cards.length > 0) {
      r = cards[cards.length - 1].getBoundingClientRect();
      x = r.right - cRect.left + 2;
    } else {
      ind.style.cssText = 'left:4px;top:0;height:70px';
      return;
    }
    ind.style.left   = x + 'px';
    ind.style.top    = (r.top - cRect.top) + 'px';
    ind.style.height = r.height + 'px';
  }

  function hideIndicator() {
    container.querySelector('.us-drop-indicator')?.remove();
    insertPos = null;
  }

  container.querySelectorAll('.us-sorting-card').forEach(el => {
    // Shift/Cmd/Ctrl-click toggles a card in the multi-select; a plain click clears it.
    el.addEventListener('click', e => {
      const srcIdx = usSortOrder[parseInt(el.dataset.pos, 10)];
      if (e.shiftKey || e.metaKey || e.ctrlKey) {
        if (usSortSelected.has(srcIdx)) usSortSelected.delete(srcIdx);
        else usSortSelected.add(srcIdx);
      } else {
        usSortSelected.clear();
      }
      renderUSSortingHand();
    });
    el.addEventListener('dragstart', e => {
      const pos    = parseInt(el.dataset.pos, 10);
      const srcIdx = usSortOrder[pos];
      usDragSrcIdx = pos;
      // Dragging a selected card carries the whole selection; otherwise just this one.
      if (usSortSelected.has(srcIdx) && usSortSelected.size > 1) {
        usSortDragGroup = usSortOrder.filter(i => usSortSelected.has(i));
      } else {
        usSortDragGroup = [srcIdx];
        usSortSelected.clear();
      }
      // Dim every card being lifted.
      container.querySelectorAll('.us-sorting-card').forEach(c => {
        if (usSortDragGroup.includes(usSortOrder[parseInt(c.dataset.pos, 10)])) c.classList.add('dragging');
      });
      e.dataTransfer.effectAllowed = 'move';
    });
    el.addEventListener('dragend', () => {
      container.querySelectorAll('.us-sorting-card.dragging').forEach(c => c.classList.remove('dragging'));
      hideIndicator();
    });
  });

  // Tear down previous container listeners before adding fresh ones.
  if (usSortHandAbort) usSortHandAbort.abort();
  usSortHandAbort = new AbortController();
  const { signal } = usSortHandAbort;

  container.addEventListener('dragover', e => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    showIndicator(getInsertPos(e));
  }, { signal });

  container.addEventListener('dragleave', e => {
    if (!container.contains(e.relatedTarget)) hideIndicator();
  }, { signal });

  container.addEventListener('drop', e => {
    e.preventDefault();
    const at = insertPos ?? getInsertPos(e);
    hideIndicator();
    const group = usSortDragGroup;
    usDragSrcIdx = null;
    usSortDragGroup = null;
    if (!group || group.length === 0) return;
    // Remove the dragged cards, then re-insert them as one block at the drop point.
    // `at` is a position in the pre-drop order; discount dragged cards before it.
    const removedBefore = usSortOrder.slice(0, at).filter(i => group.includes(i)).length;
    const insertAt = at - removedBefore;
    const newOrder = usSortOrder.filter(i => !group.includes(i));
    newOrder.splice(insertAt, 0, ...group);
    usSortOrder = newOrder;
    usSortSelected.clear();
    renderUSSortingHand();
  }, { signal });
}

// ── Routing helper: dispatch whatever is selected to a target ─────────────────
function usDispatch(targetType, targetIndex) {
  if (!usSelected) return;
  if (usSelected.type === 'tableau') {
    socket.emit('us:tableau-move', {
      code: currentRoom,
      fromCol: usSelected.colIndex, cardIndex: usSelected.cardIndex,
      toCol: targetIndex,
    });
  } else if (usSelected.type === 'foundation') {
    socket.emit('us:foundation-to-tableau', {
      code: currentRoom, suit: usSelected.suit, toCol: targetIndex,
    });
  } else {
    socket.emit('us:play', {
      code: currentRoom,
      source: usSelected.type,   // 'hand' | 'discard'
      targetType, targetIndex,
    });
  }
  usSelected = null;
  renderUSBoard();
}

// ── Tableau double-click → auto-place top card on foundation ─────────────────
document.getElementById('us-tableau').addEventListener('dblclick', e => {
  if (!usState || usState.phase !== 'playing') return;
  const cardEl = e.target.closest('.us-col-card[data-col]');
  if (!cardEl || !cardEl.classList.contains('face-up')) return;
  const colIdx  = parseInt(cardEl.dataset.col, 10);
  const cardIdx = parseInt(cardEl.dataset.card, 10);
  const col = usState.tableau[colIdx];
  if (!col || cardIdx !== col.length - 1) return; // only top card
  const card = col[cardIdx];
  if (!canPlaceOnFoundation(card, usState.foundations[card.suit])) return;
  usSelected = null;
  socket.emit('us:tableau-to-foundation', { code: currentRoom, fromCol: colIdx });
});

// ── Tableau click ─────────────────────────────────────────────────────────────
document.getElementById('us-tableau').addEventListener('click', e => {
  if (!usState || usState.phase !== 'playing') return;
  if (usDragSrc) return; // ignore clicks that end a drag
  const cardEl = e.target.closest('.us-col-card[data-col]');
  const colEl  = e.target.closest('[data-col]');
  if (!colEl) return;
  const colIdx  = parseInt(colEl.dataset.col, 10);
  const cardIdx = cardEl ? parseInt(cardEl.dataset.card, 10) : -1;

  if (cardEl && usState.tableau[colIdx]?.[cardIdx]?.faceUp) {
    if (usSelected?.type === 'tableau') {
      // Clicking a face-up card while a tableau card is selected: switch selection
      // (same card = deselect)
      if (usSelected.colIndex === colIdx && usSelected.cardIndex === cardIdx) {
        usSelected = null;
      } else {
        usSelected = { type: 'tableau', colIndex: colIdx, cardIndex: cardIdx };
      }
    } else if (usSelected) {
      // Hand or discard is selected — dispatch to this column
      usDispatch('tableau', colIdx);
      return;
    } else {
      usSelected = { type: 'tableau', colIndex: colIdx, cardIndex: cardIdx };
    }
    renderUSBoard();
    return;
  }

  // Clicked face-down card, empty slot, or column background
  if (usSelected) usDispatch('tableau', colIdx);
});

// ── Tableau drag-and-drop ─────────────────────────────────────────────────────
document.getElementById('us-tableau').addEventListener('dragstart', e => {
  if (!usState || usState.phase !== 'playing') return;
  const cardEl = e.target.closest('.us-col-card[data-col]');
  if (!cardEl || !cardEl.classList.contains('face-up')) return;
  const colIdx  = parseInt(cardEl.dataset.col, 10);
  const cardIdx = parseInt(cardEl.dataset.card, 10);
  usDragSrc = { colIdx, cardIdx };
  e.dataTransfer.effectAllowed = 'move';
  // Dim the whole sub-stack being lifted
  document.querySelectorAll(`.us-col-card[data-col="${colIdx}"]`).forEach(c => {
    if (parseInt(c.dataset.card, 10) >= cardIdx) c.classList.add('dragging-stack');
  });
});

document.getElementById('us-tableau').addEventListener('dragend', () => {
  usDragSrc = null;
  document.querySelectorAll('.dragging-stack').forEach(c => c.classList.remove('dragging-stack'));
  document.querySelectorAll('.col-drag-over').forEach(c => c.classList.remove('col-drag-over'));
  document.querySelectorAll('.foundation-drag-over').forEach(c => c.classList.remove('foundation-drag-over'));
});

document.getElementById('us-tableau').addEventListener('dragover', e => {
  if (!usDragSrc || !usState) return;
  const colEl = e.target.closest('.us-column[data-col]');
  if (!colEl) return;
  const toCol = parseInt(colEl.dataset.col, 10);

  let dragCard = null;
  if (usDragSrc.type === 'discard') {
    dragCard = usState.myDiscard?.at(-1) ?? null;
  } else if (usDragSrc.type === 'foundation') {
    dragCard = usState.foundations[usDragSrc.suit]?.at(-1) ?? null;
  } else {
    if (toCol === usDragSrc.colIdx) return;
    dragCard = usState.tableau[usDragSrc.colIdx]?.[usDragSrc.cardIdx] ?? null;
  }
  if (!dragCard) return;

  if (canStackOnTableau(dragCard, usState.tableau[toCol]?.at(-1) ?? null)) {
    e.preventDefault();
    document.querySelectorAll('.col-drag-over').forEach(c => {
      if (c !== colEl) c.classList.remove('col-drag-over');
    });
    colEl.classList.add('col-drag-over');
  }
});

document.getElementById('us-tableau').addEventListener('dragleave', e => {
  const colEl = e.target.closest('.us-column[data-col]');
  if (colEl && !colEl.contains(e.relatedTarget)) colEl.classList.remove('col-drag-over');
});

document.getElementById('us-tableau').addEventListener('drop', e => {
  e.preventDefault();
  const colEl = e.target.closest('.us-column[data-col]');
  if (!colEl || !usDragSrc) return;
  colEl.classList.remove('col-drag-over');
  const toCol = parseInt(colEl.dataset.col, 10);
  if (usDragSrc.type === 'discard') {
    usDragSrc = null;
    socket.emit('us:play', { code: currentRoom, source: 'discard', targetType: 'tableau', targetIndex: toCol });
  } else if (usDragSrc.type === 'foundation') {
    const { suit } = usDragSrc;
    usDragSrc = null;
    socket.emit('us:foundation-to-tableau', { code: currentRoom, suit, toCol });
  } else {
    const { colIdx: fromCol, cardIdx } = usDragSrc;
    usDragSrc = null;
    if (toCol === fromCol) return;
    socket.emit('us:tableau-move', { code: currentRoom, fromCol, cardIndex: cardIdx, toCol });
  }
});

// ── Foundation click: select from foundation or place onto it ─────────────────
document.getElementById('us-foundations').addEventListener('click', e => {
  if (!usState || usState.phase !== 'playing') return;
  const slot = e.target.closest('.us-foundation-slot');
  if (!slot) return;
  const suit = slot.dataset.suit;
  if (usSelected?.type === 'foundation') {
    usSelected = usSelected.suit === suit ? null : { type: 'foundation', suit };
    renderUSBoard();
  } else if (usSelected) {
    usDispatch('foundation', suit);
  } else if ((usState.foundations[suit]?.length ?? 0) > 0) {
    usSelected = { type: 'foundation', suit };
    renderUSBoard();
  }
});

// ── Foundation drag-and-drop ──────────────────────────────────────────────────
function getDragCard() {
  if (!usDragSrc || !usState) return null;
  if (usDragSrc.type === 'discard')    return usState.myDiscard?.at(-1) ?? null;
  if (usDragSrc.type === 'foundation') return usState.foundations[usDragSrc.suit]?.at(-1) ?? null;
  // Tableau: only the top card of the column can go to foundation
  const col = usState.tableau[usDragSrc.colIdx];
  if (usDragSrc.cardIdx !== (col?.length ?? 0) - 1) return null;
  return col?.[usDragSrc.cardIdx] ?? null;
}

document.getElementById('us-foundations').addEventListener('dragstart', e => {
  if (!usState || usState.phase !== 'playing') return;
  const slot = e.target.closest('.us-foundation-slot');
  if (!slot) return;
  const suit = slot.dataset.suit;
  if (!usState.foundations[suit]?.length) return;
  usDragSrc = { type: 'foundation', suit };
  e.dataTransfer.effectAllowed = 'move';
});

document.getElementById('us-foundations').addEventListener('dragend', () => {
  if (usDragSrc?.type === 'foundation') usDragSrc = null;
  document.querySelectorAll('.col-drag-over').forEach(c => c.classList.remove('col-drag-over'));
  document.querySelectorAll('.foundation-drag-over').forEach(s => s.classList.remove('foundation-drag-over'));
});

document.getElementById('us-foundations').addEventListener('dragover', e => {
  if (usDragSrc?.type === 'foundation') return; // can't drag foundation onto itself
  const card = getDragCard();
  if (!card) return;
  if (canPlaceOnFoundation(card, usState.foundations[card.suit])) {
    e.preventDefault();
    // Highlight all slots — any slot accepts; we auto-route by suit on drop
    document.querySelectorAll('.us-foundation-slot').forEach(s => s.classList.add('foundation-drag-over'));
  }
});

document.getElementById('us-foundations').addEventListener('dragleave', e => {
  if (!document.getElementById('us-foundations').contains(e.relatedTarget)) {
    document.querySelectorAll('.foundation-drag-over').forEach(s => s.classList.remove('foundation-drag-over'));
  }
});

document.getElementById('us-foundations').addEventListener('drop', e => {
  e.preventDefault();
  document.querySelectorAll('.foundation-drag-over').forEach(s => s.classList.remove('foundation-drag-over'));
  const card = getDragCard();
  if (!card || !usDragSrc) return;
  if (usDragSrc.type === 'discard') {
    usDragSrc = null;
    socket.emit('us:play', { code: currentRoom, source: 'discard', targetType: 'foundation', targetIndex: card.suit });
  } else {
    const fromCol = usDragSrc.colIdx;
    usDragSrc = null;
    socket.emit('us:tableau-to-foundation', { code: currentRoom, fromCol });
  }
});

// ── Discard drag ──────────────────────────────────────────────────────────────
document.getElementById('us-my-discard').addEventListener('dragstart', e => {
  if (!usState || usState.phase !== 'playing') return;
  if (!usState.myDiscard?.length) return;
  usDragSrc = { type: 'discard' };
  e.dataTransfer.effectAllowed = 'move';
});

document.getElementById('us-my-discard').addEventListener('dragend', () => {
  usDragSrc = null;
  document.querySelectorAll('.col-drag-over').forEach(c => c.classList.remove('col-drag-over'));
  document.querySelectorAll('.foundation-drag-over').forEach(s => s.classList.remove('foundation-drag-over'));
});

// ── Discard card click: select it ─────────────────────────────────────────────
document.getElementById('us-my-discard').addEventListener('dblclick', () => {
  if (!usState || usState.phase !== 'playing') return;
  const card = usState.myDiscard?.at(-1);
  if (!card) return;
  if (!canPlaceOnFoundation(card, usState.foundations[card.suit])) return;
  usSelected = null;
  socket.emit('us:play', { code: currentRoom, source: 'discard', targetType: 'foundation', targetIndex: card.suit });
});

document.getElementById('us-my-discard').addEventListener('click', () => {
  if (!usState || usState.phase !== 'playing') return;
  if (usState.myDiscard.length === 0) return;
  usSelected = usSelected?.type === 'discard' ? null : { type: 'discard' };
  renderUSBoard();
});

// ── End Turn button ────────────────────────────────────────────────────────────
document.getElementById('us-end-turn-btn').addEventListener('click', () => {
  if (!usState || usState.currentTurnId !== usMyId) return;
  usSelected = null;
  socket.emit('us:end-turn', { code: currentRoom });
});

// ════════════════════════════════════════════════════════════════════════════════
// ── Five Suits ───────────────────────────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════════════════

socket.on('fs:state', (view) => {
  fsState = { ...fsState, ...view };
  document.getElementById('fs-go-out-hint').classList.add('hidden');
  renderFSBoard();
});

socket.on('fs:meld-invalid', () => {
  fsShowHint("The server rejected those sets — each must be a valid book or run, and in normal play going out requires placing every card. Try again or Cancel.");
});

socket.on('fs:game-over', ({ playerOrder, roundScores, totals, winnerId }) => {
  if (!fsState) return;
  fsState.phase = 'game-over';
  document.getElementById('fs-round-end-overlay').classList.add('hidden');
  resolutionTitle.textContent = 'Five Suits — Game Over';
  resolutionSubtitle.textContent = '';
  resolutionRecord.textContent = '';
  const winnerName = playerOrder.find(p => p.id === winnerId)?.name ?? '?';
  resolutionPlayers.innerHTML = `
    <p style="text-align:center;color:#aaa;font-size:0.85rem;margin-bottom:0.5rem">Winner: <strong style="color:#4caf50">${escapeHtml(winnerName)}</strong></p>
    <table style="width:100%;border-collapse:collapse;font-size:0.82rem">
      <thead>
        <tr>
          <th style="text-align:left;color:#555;padding:0.25rem 0.4rem">Player</th>
          ${Array.from({length: roundScores[playerOrder[0].id]?.length ?? 0}, (_, i) => `<th style="color:#555;padding:0.25rem 0.3rem">R${i+1}</th>`).join('')}
          <th style="color:#e0e0e0;padding:0.25rem 0.4rem">Total</th>
        </tr>
      </thead>
      <tbody>
        ${playerOrder.map(p => `
          <tr style="${p.id === winnerId ? 'color:#4caf50' : 'color:#e0e0e0'}">
            <td style="text-align:left;padding:0.25rem 0.4rem;font-weight:${p.id === winnerId ? 700 : 400}">${escapeHtml(p.name)}${p.id === fsMyId ? ' (you)' : ''}</td>
            ${(roundScores[p.id] ?? []).map(s => `<td style="text-align:center;padding:0.25rem 0.3rem">${s}</td>`).join('')}
            <td style="text-align:center;padding:0.25rem 0.4rem;font-weight:700">${totals[p.id] ?? 0}</td>
          </tr>`).join('')}
      </tbody>
    </table>`;
  resolutionOverlay.classList.remove('hidden');
});

socket.on('fs:rejoined', ({ newId, playerOrder }) => {
  const oldId = fsMyId;
  fsMyId = newId;
  if (playerOrder) {
    const newOrderIds = playerOrder;
    fsPlayerOrder = fsPlayerOrder.map(p => {
      const newPosIdx = newOrderIds.indexOf(p.id === oldId ? newId : p.id);
      return newPosIdx !== -1 ? p : p;
    });
    // Rebuild fsPlayerOrder ids from new playerOrder
    fsPlayerOrder = fsPlayerOrder.map(p => p.id === oldId ? { ...p, id: newId } : p);
  }
  renderFSBoard();
});

// ── Five Suits rendering ───────────────────────────────────────────────────────

function fsBuildHandMap(hand, wildRank) {
  const indices = hand.map((_, i) => i);
  if (fsSortMode === 'rank') {
    indices.sort((a, b) => {
      const rankA = hand[a].joker ? 99 : FS_RANKS.indexOf(hand[a].rank);
      const rankB = hand[b].joker ? 99 : FS_RANKS.indexOf(hand[b].rank);
      if (rankA !== rankB) return rankA - rankB;
      const suitA = hand[a].joker ? 99 : FS_SUITS.indexOf(hand[a].suit);
      const suitB = hand[b].joker ? 99 : FS_SUITS.indexOf(hand[b].suit);
      return suitA - suitB;
    });
  } else {
    indices.sort((a, b) => {
      const suitA = hand[a].joker ? 99 : FS_SUITS.indexOf(hand[a].suit);
      const suitB = hand[b].joker ? 99 : FS_SUITS.indexOf(hand[b].suit);
      if (suitA !== suitB) return suitA - suitB;
      const rankA = hand[a].joker ? 99 : FS_RANKS.indexOf(hand[a].rank);
      const rankB = hand[b].joker ? 99 : FS_RANKS.indexOf(hand[b].rank);
      return rankA - rankB;
    });
  }
  return indices;
}

// Stable-ish identity for a card (duplicates across the two decks share a signature).
function fsCardSig(c) {
  return c.joker ? 'joker' : `${c.suit}:${c.rank}`;
}

// Display order of ALL hand indices. Honours a manual drag order when one is set,
// otherwise sorts by rank or suit. The manual order is stored as card signatures so
// it survives draws/discards; a brand-new card (a fresh draw) falls to the end.
function fsComputeHandOrder(hand, wildRank) {
  if (fsSortMode === 'manual' && Array.isArray(fsManualSig)) {
    const remaining = hand.map((_, i) => i);
    const order = [];
    for (const sig of fsManualSig) {
      const pos = remaining.findIndex(i => fsCardSig(hand[i]) === sig);
      if (pos !== -1) order.push(remaining.splice(pos, 1)[0]);
    }
    order.push(...remaining);
    return order;
  }
  return fsBuildHandMap(hand, wildRank);
}

// Going out: is there a single discard that leaves a 3–5 card valid set behind?
// Returns { setIdxs, discardIdx } (original hand indices) or null.
function fsFindAutoSet(unstagedIdxs, hand, wildRank) {
  if (unstagedIdxs.length < 4 || unstagedIdxs.length > 6) return null;
  for (const d of unstagedIdxs) {
    const rest = unstagedIdxs.filter(i => i !== d);
    if (fsValidateMeld(rest.map(i => hand[i]), wildRank)) return { setIdxs: rest, discardIdx: d };
  }
  return null;
}

// Toggle a card's selection. Discarding uses single-select (clicking a new card
// replaces the old one); laying down sets uses multi-select.
function fsToggleSelect(origIdx) {
  if (fsLayMode) {
    if (fsSelected.has(origIdx)) fsSelected.delete(origIdx);
    else fsSelected.add(origIdx);
  } else if (fsSelected.has(origIdx) && fsSelected.size === 1) {
    fsSelected.clear();
  } else {
    fsSelected = new Set([origIdx]);
  }
  renderFSBoard();
}

// Client-side mirror of the server's validateMeld (server re-validates everything).
function fsValidateMeld(cards, wildRank) {
  if (!cards || cards.length < 3) return null;
  const isWild = c => c.joker || c.rank === wildRank;
  const naturals = cards.filter(c => !isWild(c));
  if (naturals.length === 0) return null;
  // Book: all naturals same rank.
  if (naturals.every(c => c.rank === naturals[0].rank)) return 'book';
  // Run: all naturals same (non-joker) suit, no duplicate ranks, enough wilds for gaps.
  const runSuit = naturals[0].suit;
  if (runSuit === 'joker') return null;
  if (!naturals.every(c => c.suit === runSuit)) return null;
  const idxs = naturals.map(c => FS_RANKS.indexOf(c.rank));
  if (idxs.some(i => i === -1)) return null;
  if (new Set(idxs).size !== naturals.length) return null;
  const gapsNeeded = (Math.max(...idxs) - Math.min(...idxs) + 1) - naturals.length;
  const wilds = cards.filter(isWild);
  if (wilds.length < gapsNeeded) return null;
  return 'run';
}

function fsShowHint(msg) {
  document.getElementById('fs-go-out-hint-text').textContent = msg;
  document.getElementById('fs-go-out-hint').classList.remove('hidden');
}

function fsCardHtml(card, selected, wildRank, displayIdx) {
  const selClass = selected ? ' selected' : '';
  const idxAttr  = displayIdx !== undefined ? ` data-card-idx="${displayIdx}"` : '';
  if (card.joker) {
    return `<div class="fs-card joker${selClass}"${idxAttr}>
      <span class="fs-card-tl">Jo<br>★</span>
      <span class="fs-card-suit">★</span>
    </div>`;
  }
  const sym      = FS_SUIT_SYMBOLS[card.suit] ?? card.suit[0];
  const suitCls  = card.suit;
  const wildCls  = card.rank === wildRank ? ' wild-rank' : '';
  return `<div class="fs-card ${suitCls}${wildCls}${selClass}"${idxAttr}>
    <span class="fs-card-tl">${card.rank}<br>${sym}</span>
    <span class="fs-card-suit">${sym}</span>
  </div>`;
}

function renderFSBoard() {
  if (!fsState) return;
  console.log('[FS] renderFSBoard called, phase:', fsState.phase, 'myHand:', fsState.myHand?.length);
  const {
    myHand, discardTop, discardCount, drawCount,
    melds, playerOrder, currentTurnId, phase,
    round, wildRank, roundScores, hasDrawn,
    goOutPlayerId, handSizes,
  } = fsState;

  const isMyTurn = currentTurnId === fsMyId;
  const iHaveDrawn = hasDrawn.includes(fsMyId);
  const inPlay = ['playing', 'final-round'].includes(phase);
  // My active window: it's my turn, I've drawn, and I haven't discarded yet (discard
  // ends the turn). This is when I may stage sets and go out.
  const myActiveTurn = isMyTurn && iHaveDrawn && inPlay;

  // Once that window passes (turn advanced, round changed, etc.), drop client-side
  // staging and any lingering selection.
  if (!myActiveTurn) {
    if (fsLayMode || fsStagedSets.length || fsSelected.size) {
      fsLayMode = false; fsStagedSets = []; fsSelected = new Set();
    }
  }
  const stagedFlat = new Set(fsStagedSets.flat());

  // The freshly drawn card is always the last card in hand during my active window;
  // it's shown off to the side (unless it's been staged into a set).
  const drawnIdx = myActiveTurn && myHand.length > 0 ? myHand.length - 1 : -1;
  const drawnShown = drawnIdx >= 0 && !stagedFlat.has(drawnIdx);

  // Info bar
  document.getElementById('fs-round-num').textContent = round;
  document.getElementById('fs-wild-rank').textContent = wildRank;

  // Rebuild hand display order (manual drag order, or rank/suit sort)
  fsHandMap = fsComputeHandOrder(myHand, wildRank);

  // Draw pile
  const drawPileEl = document.getElementById('fs-draw-pile');
  const canDraw = isMyTurn && ['playing', 'final-round'].includes(phase) && !iHaveDrawn;
  drawPileEl.innerHTML = `<div class="fs-draw-card${canDraw ? ' drawable' : ''}">
    <div class="fs-card-back-inner"></div>
  </div>`;
  document.getElementById('fs-draw-count').textContent = `${drawCount} left`;

  // Discard pile
  const discardTopEl = document.getElementById('fs-discard-top');
  if (discardTop) {
    discardTopEl.innerHTML = fsCardHtml(discardTop, false, wildRank);
    const topCardEl = discardTopEl.firstElementChild;
    if (topCardEl) {
      topCardEl.classList.add('fs-discard-card');
      if (canDraw) topCardEl.classList.add('drawable');
    }
  } else {
    discardTopEl.innerHTML = `<div class="fs-card-empty">Empty</div>`;
  }
  document.getElementById('fs-discard-count').textContent = `${discardCount} in pile`;

  // Turn indicator
  const turnEl = document.getElementById('fs-turn-indicator');
  if (phase === 'round-end') {
    turnEl.textContent = 'Round complete — waiting for all players…';
    turnEl.className = 'fs-turn-indicator';
  } else if (phase === 'final-round') {
    const goOutName = fsPlayerOrder.find(p => p.id === goOutPlayerId)?.name ?? '?';
    if (isMyTurn) {
      turnEl.textContent = !iHaveDrawn ? 'Final round — draw a card'
                         : 'Final round — lay down any sets you can, then discard to finish';
      turnEl.className = 'fs-turn-indicator my-turn';
    } else {
      const curName = fsPlayerOrder.find(p => p.id === currentTurnId)?.name ?? '?';
      turnEl.textContent = `${escapeHtml(goOutName)} went out — ${escapeHtml(curName)}'s final turn`;
      turnEl.className = 'fs-turn-indicator';
    }
  } else if (phase === 'game-over') {
    turnEl.textContent = 'Game over!';
    turnEl.className = 'fs-turn-indicator';
  } else {
    if (isMyTurn) {
      turnEl.textContent = !iHaveDrawn ? 'Your turn — draw a card'
                         : fsLayMode ? 'Going out — build your sets, then discard your last card'
                         : 'Discard a card to end your turn, or Go Out';
      turnEl.className = 'fs-turn-indicator my-turn';
    } else {
      const curName = fsPlayerOrder.find(p => p.id === currentTurnId)?.name ?? '?';
      turnEl.textContent = `${escapeHtml(curName)}'s turn`;
      turnEl.className = 'fs-turn-indicator';
    }
  }

  // Opponents row
  const opponentsEl = document.getElementById('fs-opponents-row');
  const opponents = fsPlayerOrder.filter(p => p.id !== fsMyId);
  opponentsEl.innerHTML = opponents.map(p => {
    const count = handSizes[p.id] ?? 0;
    const isActive = p.id === currentTurnId;
    return `<div class="fs-opponent-chip${isActive ? ' active-turn' : ''}">
      <span class="fs-opponent-name">${escapeHtml(p.name)}</span>
      <span class="fs-opponent-count">${count} card${count !== 1 ? 's' : ''}</span>
    </div>`;
  }).join('');

  // Melds area
  const meldsEl = document.getElementById('fs-melds-area');
  const allPlayersWithMelds = playerOrder.filter(id => (melds[id]?.length ?? 0) > 0);
  if (allPlayersWithMelds.length === 0) {
    meldsEl.innerHTML = '<p class="fs-melds-empty">No melds yet</p>';
  } else {
    meldsEl.innerHTML = allPlayersWithMelds.map(id => {
      const name = fsPlayerOrder.find(p => p.id === id)?.name ?? id;
      const playerMelds = melds[id] ?? [];
      const meldsHtml = playerMelds.map(meld => {
        const cardsHtml = meld.cards.map(c => fsCardHtml(c, false, wildRank)).join('');
        return `<div class="fs-meld-row">
          <span class="fs-meld-type-badge">${meld.type}</span>
          <div class="fs-meld-cards">${cardsHtml}</div>
        </div>`;
      }).join('');
      return `<div class="fs-meld-group">
        <div class="fs-meld-label">${escapeHtml(name)}${id === fsMyId ? ' (you)' : ''}</div>
        ${meldsHtml}
      </div>`;
    }).join('');
  }

  // Staged sets (client-side, not yet committed) — only shown while laying down.
  const stagedEl = document.getElementById('fs-staged-sets');
  if (fsLayMode || fsStagedSets.length) {
    stagedEl.classList.remove('hidden');
    stagedEl.innerHTML = fsStagedSets.length
      ? fsStagedSets.map((grp, gi) =>
          `<div class="fs-staged-group"><span class="fs-staged-label">Set ${gi + 1}</span>` +
          `<div class="fs-staged-cards">${grp.map(i => fsCardHtml(myHand[i], false, wildRank)).join('')}</div></div>`
        ).join('')
      : '<span class="fs-staged-empty">Select cards, then Make Set.</span>';
  } else {
    stagedEl.classList.add('hidden');
    stagedEl.innerHTML = '';
  }

  // Hand — staged cards and the just-drawn card are shown elsewhere. Cards carry
  // their ORIGINAL hand index so selection survives sorting and staging.
  document.getElementById('fs-hand-count').textContent = myHand.length - stagedFlat.size;
  const handEl = document.getElementById('fs-hand-row');
  handEl.innerHTML = fsHandMap
    .filter(origIdx => !stagedFlat.has(origIdx) && origIdx !== (drawnShown ? drawnIdx : -1))
    .map(origIdx => fsCardHtml(myHand[origIdx], fsSelected.has(origIdx), wildRank, origIdx))
    .join('');
  // Hand cards are draggable so the player can hand-sort them.
  handEl.querySelectorAll('.fs-card').forEach(el => { el.draggable = true; });

  // Just-drawn card, off to the side.
  const drawnSlot = document.getElementById('fs-drawn-slot');
  if (drawnShown) {
    drawnSlot.classList.remove('hidden');
    drawnSlot.innerHTML = `<span class="fs-drawn-label">Just drew</span>` +
      fsCardHtml(myHand[drawnIdx], fsSelected.has(drawnIdx), wildRank, drawnIdx);
  } else {
    drawnSlot.classList.add('hidden');
    drawnSlot.innerHTML = '';
  }

  // Sort button active states
  document.getElementById('fs-sort-rank-btn').classList.toggle('active', fsSortMode === 'rank');
  document.getElementById('fs-sort-suit-btn').classList.toggle('active', fsSortMode === 'suit');

  // Action buttons — flow is Draw → (optionally Go Out / lay sets) → Discard (ends turn).
  const discardBtn = document.getElementById('fs-discard-btn');
  const layBtn     = document.getElementById('fs-lay-btn');
  const makeSetBtn = document.getElementById('fs-make-set-btn');
  const cancelBtn  = document.getElementById('fs-cancel-lay-btn');

  // Discard is the turn-ender: enabled once I've drawn and exactly one card is picked.
  discardBtn.disabled = !(myActiveTurn && fsSelected.size === 1);

  if (fsLayMode) {
    layBtn.classList.add('hidden');
    makeSetBtn.classList.remove('hidden');
    cancelBtn.classList.remove('hidden');
    makeSetBtn.disabled = !(myActiveTurn && fsSelected.size >= 3);
  } else {
    layBtn.classList.remove('hidden');
    makeSetBtn.classList.add('hidden');
    cancelBtn.classList.add('hidden');
    layBtn.textContent = phase === 'final-round' ? 'Lay Down Sets' : 'Go Out';
    layBtn.disabled = !myActiveTurn;
  }

  // Going out: offer to auto-build the last 3–5 cards into a single set.
  const autoPrompt = document.getElementById('fs-auto-set-prompt');
  let autoSet = null;
  if (fsLayMode && phase !== 'final-round' && myActiveTurn) {
    const unstaged = fsHandMap.filter(i => !stagedFlat.has(i));
    autoSet = fsFindAutoSet(unstaged, myHand, wildRank);
  }
  fsPendingAutoSet = autoSet;
  autoPrompt.classList.toggle('hidden', !autoSet);

  // Round-end overlay
  const roundEndOverlay = document.getElementById('fs-round-end-overlay');
  if (phase === 'round-end') {
    document.getElementById('fs-round-end-title').textContent = `Round ${round} Complete`;
    document.getElementById('fs-next-round-num').textContent  = round + 1;

    // Show per-player scores for this round
    const lastRoundIdx = (roundScores[playerOrder[0]]?.length ?? 1) - 1;
    const roundEndContent = document.getElementById('fs-round-end-content');
    roundEndContent.innerHTML = `<table style="width:100%;border-collapse:collapse;font-size:0.85rem">
      <thead>
        <tr>
          <th style="text-align:left;color:#555;padding:0.25rem 0.4rem">Player</th>
          <th style="color:#555;padding:0.25rem 0.4rem">This Round</th>
          <th style="color:#e0e0e0;padding:0.25rem 0.4rem">Total</th>
        </tr>
      </thead>
      <tbody>
        ${playerOrder.map(id => {
          const pName = fsPlayerOrder.find(p => p.id === id)?.name ?? id;
          const scores = roundScores[id] ?? [];
          const thisRound = scores[scores.length - 1] ?? 0;
          const total = scores.reduce((s, v) => s + v, 0);
          return `<tr style="color:#e0e0e0">
            <td style="text-align:left;padding:0.25rem 0.4rem">${escapeHtml(pName)}${id === fsMyId ? ' (you)' : ''}</td>
            <td style="text-align:center;padding:0.25rem 0.4rem">${thisRound}</td>
            <td style="text-align:center;padding:0.25rem 0.4rem;font-weight:700">${total}</td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>`;
    roundEndOverlay.classList.remove('hidden');
  } else {
    roundEndOverlay.classList.add('hidden');
  }
}

// ── Scores overlay ─────────────────────────────────────────────────────────────
function renderFSScores() {
  if (!fsState) return;
  const { playerOrder, roundScores } = fsState;
  const maxRounds = Math.max(...playerOrder.map(id => (roundScores[id] ?? []).length));
  const headerCols = Array.from({ length: maxRounds }, (_, i) => `<th style="color:#555;padding:0.2rem 0.3rem">R${i+1}</th>`).join('');
  const rows = playerOrder.map(id => {
    const pName  = fsPlayerOrder.find(p => p.id === id)?.name ?? id;
    const scores = roundScores[id] ?? [];
    const total  = scores.reduce((s, v) => s + v, 0);
    const cells  = Array.from({ length: maxRounds }, (_, i) => `<td style="text-align:center;padding:0.2rem 0.3rem">${scores[i] ?? '—'}</td>`).join('');
    return `<tr style="color:#e0e0e0">
      <td style="text-align:left;padding:0.2rem 0.4rem">${escapeHtml(pName)}${id === fsMyId ? ' (you)' : ''}</td>
      ${cells}
      <td style="text-align:center;padding:0.2rem 0.4rem;font-weight:700">${total}</td>
    </tr>`;
  }).join('');
  document.getElementById('fs-scores-content').innerHTML = `
    <table style="width:100%;border-collapse:collapse;font-size:0.8rem">
      <thead>
        <tr>
          <th style="text-align:left;color:#555;padding:0.2rem 0.4rem">Player</th>
          ${headerCols}
          <th style="color:#e0e0e0;padding:0.2rem 0.4rem">Total</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;
}

// ── Button handlers ─────────────────────────────────────────────────────────────
document.getElementById('fs-scores-btn').addEventListener('click', () => {
  renderFSScores();
  document.getElementById('fs-scores-overlay').classList.remove('hidden');
});

document.getElementById('fs-scores-close').addEventListener('click', () => {
  document.getElementById('fs-scores-overlay').classList.add('hidden');
});

document.getElementById('fs-sort-rank-btn').addEventListener('click', () => {
  fsSortMode = 'rank';
  fsManualSig = null;
  fsSelected = new Set();
  renderFSBoard();
});

document.getElementById('fs-sort-suit-btn').addEventListener('click', () => {
  fsSortMode = 'suit';
  fsManualSig = null;
  fsSelected = new Set();
  renderFSBoard();
});

// Discard the single selected card — THIS ENDS THE TURN, laying any staged sets.
// On success the server broadcasts fresh state (which clears our staging); on
// rejection fs:meld-invalid fires and the staging is kept so the player can retry.
document.getElementById('fs-discard-btn').addEventListener('click', () => {
  if (!fsState || fsSelected.size !== 1) return;
  const origIdx = [...fsSelected][0];
  const sets = fsStagedSets.slice();
  document.getElementById('fs-go-out-hint').classList.add('hidden');
  socket.emit('fs:discard', { code: currentRoom, index: origIdx, sets });
});

// Enter lay-down mode (reveals the Make Set / Cancel controls).
document.getElementById('fs-lay-btn').addEventListener('click', () => {
  if (!fsState) return;
  fsLayMode = true;
  fsSelected = new Set();
  document.getElementById('fs-go-out-hint').classList.add('hidden');
  renderFSBoard();
});

// Validate the current selection and stage it as a set (client-side only).
document.getElementById('fs-make-set-btn').addEventListener('click', () => {
  if (!fsState) return;
  const idxs = [...fsSelected];
  if (idxs.length < 3) { fsShowHint('Select 3 or more cards to form a set.'); return; }
  const cards = idxs.map(i => fsState.myHand[i]);
  const type = fsValidateMeld(cards, fsState.wildRank);
  if (!type) {
    fsShowHint("Not a valid set — need a book (same rank) or run (consecutive, same suit). Wilds & jokers can fill in.");
    return;
  }
  fsStagedSets.push(idxs);
  fsSelected = new Set();
  document.getElementById('fs-go-out-hint').classList.add('hidden');
  renderFSBoard();
});

// Auto-set prompt: stage the detected 3–5 card set, and pre-select the leftover
// card for discard so the player just has to press Discard to go out.
document.getElementById('fs-auto-set-yes').addEventListener('click', () => {
  if (!fsState || !fsPendingAutoSet) return;
  const { setIdxs, discardIdx } = fsPendingAutoSet;
  fsStagedSets.push(setIdxs.slice());
  fsSelected = new Set([discardIdx]);
  document.getElementById('fs-go-out-hint').classList.add('hidden');
  renderFSBoard();
});

// Cancel lay-down: nothing was sent to the server, so just restore the hand.
document.getElementById('fs-cancel-lay-btn').addEventListener('click', () => {
  fsLayMode = false;
  fsStagedSets = [];
  fsSelected = new Set();
  document.getElementById('fs-go-out-hint').classList.add('hidden');
  renderFSBoard();
});

document.getElementById('fs-next-round-btn').addEventListener('click', () => {
  socket.emit('fs:round-ready', { code: currentRoom });
});

// ── Draw pile click ────────────────────────────────────────────────────────────
document.getElementById('fs-draw-pile').addEventListener('click', () => {
  if (!fsState) return;
  const { phase, currentTurnId, hasDrawn } = fsState;
  if (!['playing', 'final-round'].includes(phase)) return;
  if (currentTurnId !== fsMyId) return;
  if (hasDrawn.includes(fsMyId)) return;
  socket.emit('fs:draw-deck', { code: currentRoom });
});

// ── Discard top click ──────────────────────────────────────────────────────────
document.getElementById('fs-discard-top').addEventListener('click', () => {
  if (!fsState) return;
  const { phase, currentTurnId, hasDrawn, discardTop } = fsState;
  if (!discardTop) return;
  if (!['playing', 'final-round'].includes(phase)) return;
  if (currentTurnId !== fsMyId) return;
  if (hasDrawn.includes(fsMyId)) return;
  socket.emit('fs:draw-discard', { code: currentRoom });
});

// ── Hand card / drawn card click (select) ───────────────────────────────────────
function fsHandClick(e) {
  if (fsHandDragMoved) return; // a drag just finished — ignore the trailing click
  const cardEl = e.target.closest('[data-card-idx]');
  if (!cardEl) return;
  fsToggleSelect(parseInt(cardEl.dataset.cardIdx, 10));
}
document.getElementById('fs-hand-row').addEventListener('click', fsHandClick);
document.getElementById('fs-drawn-slot').addEventListener('click', fsHandClick);

// ── Hand drag-to-sort (manual ordering) ─────────────────────────────────────────
let fsHandDragIdx   = null; // original index of the card being dragged
let fsHandDragMoved = false;
const fsHandRowEl = document.getElementById('fs-hand-row');

fsHandRowEl.addEventListener('dragstart', (e) => {
  const cardEl = e.target.closest('[data-card-idx]');
  if (!cardEl) return;
  fsHandDragIdx = parseInt(cardEl.dataset.cardIdx, 10);
  fsHandDragMoved = false;
  cardEl.classList.add('fs-dragging');
  e.dataTransfer.effectAllowed = 'move';
});

fsHandRowEl.addEventListener('dragover', (e) => {
  if (fsHandDragIdx === null) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
});

fsHandRowEl.addEventListener('drop', (e) => {
  if (fsHandDragIdx === null || !fsState) return;
  e.preventDefault();
  fsHandDragMoved = true;
  // Which visible card did we drop before? (null = after the last one.)
  const overEl = e.target.closest('[data-card-idx]');
  const beforeIdx = overEl ? parseInt(overEl.dataset.cardIdx, 10) : null;
  const hand = fsState.myHand;
  const full = fsComputeHandOrder(hand, fsState.wildRank);
  const from = full.indexOf(fsHandDragIdx);
  if (from === -1) { fsHandDragIdx = null; return; }
  full.splice(from, 1);
  let to;
  if (beforeIdx !== null && beforeIdx !== fsHandDragIdx) {
    to = full.indexOf(beforeIdx);
  } else {
    to = full.length; // dropped on itself or past the end → leave near the end
  }
  full.splice(to, 0, fsHandDragIdx);
  fsSortMode = 'manual';
  fsManualSig = full.map(i => fsCardSig(hand[i]));
  fsHandDragIdx = null;
  renderFSBoard();
});

fsHandRowEl.addEventListener('dragend', () => {
  fsHandRowEl.querySelectorAll('.fs-dragging').forEach(el => el.classList.remove('fs-dragging'));
  fsHandDragIdx = null;
  // Clear the drag-moved guard after the trailing click has had a chance to fire.
  setTimeout(() => { fsHandDragMoved = false; }, 0);
});

// ── Utility ────────────────────────────────────────────────────────────────────
function escapeHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
