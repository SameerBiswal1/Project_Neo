// Stage 1 unit checks: allowlist extensions, registry, prompt building.
const { validatePlan, describeAIAction } = require('./aiPlan');
const { toProviderTools, isSensitiveAction } = require('./toolRegistry');
const { parseWhatsAppSend, parseWhatsAppCall, parseCalculatorRequest, evalCalcExpression, parseYouTubeTrailerPlay, parseYouTubeChoicePlay, parseFastCommand, splitCommandLines, actionSignature, usableObservation, isCleanQuery, titleMatchesTopic, goalLooksReached, expectedCallHint } = require('./chatEngine');
const { parseToolCallJson, textToDecision, sanitizePickedQuery, fallbackSearchQuery } = require('./ai');
<<<<<<< HEAD
const { normalizeTargetLabel, samePageUrl, openNewTaskTab } = require('./controller');
=======
const { normalizeTargetLabel, samePageUrl } = require('./controller');
const { normalizeOpenAIMessages } = require('./providers/shared');
>>>>>>> c2a1c7e27eb6e58948872990d9b9aaf357ba2a19
const pm = require('./promptManager');

let failed = 0;
const t = (name, fn) => {
  try {
    fn();
    console.log('PASS', name);
  } catch (e) {
    failed += 1;
    console.log('FAIL', name, '-', e.message);
  }
};

t('openNewTab valid', () => {
  const a = validatePlan([{ action: 'openNewTab' }], {})[0];
  if (a.type !== 'openNewTab' || a.target !== null) throw new Error(JSON.stringify(a));
});
t('openNewTab with url', () => {
  const a = validatePlan([{ action: 'openNewTab', url: 'https://example.com' }], {})[0];
  if (a.target !== 'https://example.com') throw new Error('bad');
});
t('switchTab valid', () => {
  const a = validatePlan([{ action: 'switchTab', index: 2 }], {})[0];
  if (a.index !== 2) throw new Error('bad');
});
t('switchTab out of range rejected', () => {
  try {
    validatePlan([{ action: 'switchTab', index: 99 }], {});
  } catch (e) {
    return; // expected
  }
  throw new Error('should have thrown');
});
t('closeTab no index', () => {
  const a = validatePlan([{ action: 'closeTab' }], {})[0];
  if (a.index !== null) throw new Error('bad');
});
t('waitForPage defaults to 2s', () => {
  const a = validatePlan([{ action: 'waitForPage' }], {})[0];
  if (a.ms !== 2000) throw new Error('ms=' + a.ms);
});
t('pressKey alias -> press', () => {
  const a = validatePlan([{ action: 'pressKey', key: 'enter' }], {})[0];
  if (a.type !== 'press' || a.key !== 'enter') throw new Error(JSON.stringify(a));
});
t('goForward alias -> forward', () => {
  const a = validatePlan([{ action: 'goForward' }], {})[0];
  if (a.type !== 'forward') throw new Error('bad');
});
t('fill alias -> type', () => {
  const a = validatePlan([{ action: 'fill', target: 'q', text: 'hi' }], {})[0];
  if (a.type !== 'type') throw new Error('bad');
});
t('getPageText/getLinks/takeScreenshot aliases', () => {
  const a = validatePlan([{ action: 'getPageText' }, { action: 'getLinks' }, { action: 'takeScreenshot' }], {});
  if (a.map((x) => x.type).join(',') !== 'read,links,screenshot') throw new Error('bad');
});
t('localhost blocked for AI plans', () => {
  try {
    validatePlan([{ action: 'navigate', url: 'http://localhost:3001' }], {});
  } catch (e) {
    return; // expected
  }
  throw new Error('not blocked');
});
t('private IP blocked for AI plans', () => {
  try {
    validatePlan([{ action: 'navigate', url: 'http://192.168.1.5/x' }], {});
  } catch (e) {
    return; // expected
  }
  throw new Error('not blocked');
});
t('localhost allowed with allowPrivateUrls', () => {
  validatePlan([{ action: 'navigate', url: 'http://localhost:5173' }], { allowPrivateUrls: true });
});
t('public URL still allowed', () => {
  validatePlan([{ action: 'navigate', url: 'https://example.com' }], {});
});
t('bare domain gets https://', () => {
  const a = validatePlan([{ action: 'navigate', url: 'example.com' }], {})[0];
  if (a.target !== 'https://example.com') throw new Error(a.target);
});
t('trailing dot stripped', () => {
  const a = validatePlan([{ action: 'navigate', url: 'google.com.' }], {})[0];
  if (a.target !== 'https://google.com') throw new Error(a.target);
});
t('site alias resolved', () => {
  const a = validatePlan([{ action: 'navigate', url: 'youtube' }], {})[0];
  if (a.target !== 'https://www.youtube.com') throw new Error(a.target);
});
t('whatsapp alias and search site accepted', () => {
  const a = validatePlan([{ action: 'navigate', url: 'whatsapp' }], {})[0];
  if (a.target !== 'https://web.whatsapp.com') throw new Error(a.target);
  const b = validatePlan([{ action: 'search', query: 'sameer', site: 'whatsapp' }], {})[0];
  if (b.site !== 'whatsapp') throw new Error(String(b.site));
  const c = validatePlan([{ action: 'search', query: 'sameer', site: 'whatsapp web' }], {})[0];
  if (c.site !== 'whatsappweb') throw new Error(String(c.site));
});
t('search site given as full URL is normalized', () => {
  const a = validatePlan([{ action: 'search', query: 'sameer', site: 'https://web.whatsapp.com/' }], {})[0];
  if (a.site !== 'web.whatsapp.com') throw new Error(String(a.site));
  const b = validatePlan([{ action: 'search', query: 'x', site: 'www.google.com' }], {})[0];
  if (b.site !== 'google.com') throw new Error(String(b.site));
  const c = validatePlan([{ action: 'search', query: 'x', site: 'web.whatsapp.com' }], {})[0];
  if (c.site !== 'web.whatsapp.com') throw new Error(String(c.site));
  for (const bad of ['http://localhost:3000/', 'http://192.168.1.10/', 'ftp://example.com/', 'https://user:pass@example.com/']) {
    let blocked = false;
    try {
      validatePlan([{ action: 'search', query: 'x', site: bad }], {});
    } catch {
      blocked = true;
    }
    if (!blocked) throw new Error(`site was not rejected: ${bad}`);
  }
});
t('bare word becomes .com (or site alias)', () => {
  const a = validatePlan([{ action: 'navigate', url: 'google' }], {})[0];
  if (a.target !== 'https://www.google.com') throw new Error(a.target);
  const b = validatePlan([{ action: 'navigate', url: 'dribbble' }], {})[0];
  if (b.target !== 'https://dribbble.com') throw new Error(b.target);
});
t('code field still rejected', () => {
  try {
    validatePlan([{ action: 'click', target: 'x', code: 'alert(1)' }], {});
  } catch (e) {
    return; // expected
  }
  throw new Error('not rejected');
});
t('javascript: URL still rejected', () => {
  try {
    validatePlan([{ action: 'navigate', url: 'javascript:alert(1)' }], {});
  } catch (e) {
    return; // expected
  }
  throw new Error('not rejected');
});
t('sensitive click detected', () => {
  if (!isSensitiveAction({ type: 'click', text: 'Buy now' })) throw new Error('miss');
});
t('normal click not sensitive', () => {
  if (isSensitiveAction({ type: 'click', text: 'Search' })) throw new Error('false positive');
});
t('payment URL sensitive', () => {
  if (!isSensitiveAction({ type: 'navigate', target: 'https://paypal.com/checkout' })) throw new Error('miss');
});
t('describe new actions', () => {
  const labels = [
    describeAIAction(validatePlan([{ action: 'switchTab', index: 2 }], {})[0]),
    describeAIAction(validatePlan([{ action: 'closeTab' }], {})[0]),
    describeAIAction(validatePlan([{ action: 'goForward' }], {})[0]),
    describeAIAction(validatePlan([{ action: 'getLinks' }], {})[0]),
  ];
  if (labels[0] !== 'Switch to tab #2') throw new Error(labels[0]);
  if (labels[1] !== 'Close task tab') throw new Error(labels[1]);
});
const tools = toProviderTools();
t('19 provider tools (18 actions + done control tool)', () => {
  if (tools.length !== 19) throw new Error('count=' + tools.length);
  if (tools[18].function.name !== 'done') throw new Error('done tool missing');
});
t('tool schemas well-formed', () => {
  for (const tool of tools) {
    if (!tool.function.name || !tool.function.parameters || tool.function.parameters.type !== 'object') {
      throw new Error(JSON.stringify(tool));
    }
  }
});
const turns = [
  { page: { url: '', title: '', elements: [] } },
  {
    decision: { decision: 'act', action: { action: 'navigate', url: 'https://x.com' }, reason: 'open site' },
    step: 'Navigate to x.com',
    status: 'ok',
    page: { url: 'https://x.com', title: 'X', elements: ['link: "Home"'] },
  },
];
const msgs = pm.buildDecisionMessages({ command: 'test command', turns });
t('decision messages built', () => {
  // system + user start + assistant decision + user observation = 4
  if (msgs[0].role !== 'system' || msgs.length !== 4) throw new Error('len=' + msgs.length);
  if (!msgs[0].content.includes('You are NEO')) throw new Error('missing NEO identity');
  if (!msgs[0].content.includes('Observe')) throw new Error('missing loop rules');
});

t('whatsapp send request parsed to contact + body only', () => {
  const cases = [
    ['open whatsapp and search Mine then send a massage : time re khaa', 'Mine', 'time re khaa'],
    ['open whatsapp search for Mine send him one  massage : time re khaaa', 'Mine', 'time re khaaa'],
    ['open whatsapp search for sameer send him hiiiiiii', 'sameer', 'hiiiiiii'],
    ['open whatsapp and search Sameer Cutm then send a message : hello there', 'Sameer Cutm', 'hello there'],
  ];
  for (const [input, contact, text] of cases) {
    const parsed = parseWhatsAppSend(input);
    if (!parsed || parsed.contact !== contact || parsed.text !== text) {
      throw new Error(`${input} -> ${JSON.stringify(parsed)}`);
    }
  }
  if (parseWhatsAppSend('open whatsapp and search Mine') !== null) throw new Error('search-only should not parse as send');
  if (parseWhatsAppSend('search Mine then send a massage : hi') !== null) throw new Error('non-whatsapp should not parse');
  if (parseWhatsAppSend('open youtube and search payal') !== null) throw new Error('youtube should not parse');
});
t('send goal needs type plus enter', () => {
  const msg = 'open whatsapp and search Mine then send a massage : time re khaa';
  const page = { url: 'https://web.whatsapp.com/' };
  if (goalLooksReached(msg, [{ type: 'search', query: 'Mine', site: 'whatsapp' }], page)) throw new Error('search alone counted as sent');
  if (goalLooksReached(msg, [{ type: 'type', target: 'Type a message', text: 'time re khaa' }], page)) throw new Error('typed alone counted as sent');
  const done = [{ type: 'type', target: 'Type a message', text: 'time re khaa' }, { type: 'press', key: 'enter' }];
  if (!goalLooksReached(msg, done, page)) throw new Error('type+enter should count as sent');
  if (expectedCallHint(msg, done[0], [done[0]]) !== 'pressKey(key="enter")') throw new Error('hint should ask for enter');
});
t('same page URL comparison for tab reuse', () => {
  if (typeof openNewTaskTab !== 'function') throw new Error('openNewTaskTab not exported');
  if (!samePageUrl('https://www.youtube.com/results?search_query=lofi', 'https://www.youtube.com/results?search_query=lofi')) throw new Error('same url');
  if (!samePageUrl('https://web.whatsapp.com/', 'https://web.whatsapp.com')) throw new Error('trailing slash');
  if (samePageUrl('https://www.youtube.com/watch?v=1', 'https://www.youtube.com/watch?v=2')) throw new Error('different video treated same');
  if (samePageUrl('https://example.com/', 'about:blank')) throw new Error('blank treated same');
});
t('snapshot-style target labels normalized', () => {
  if (normalizeTargetLabel('input: "Type a message to Mine"') !== 'Type a message to Mine') throw new Error('input prefix not stripped');
  if (normalizeTargetLabel('button: "Send"') !== 'Send') throw new Error('button prefix not stripped');
});
t('fast command parser covers simple tasks only', () => {
  const cases = [
    ['open example.com', 'navigate', null, false],
    ['open youtube', 'navigate', null, false],
    ['open youtube search lofi music and play a video', 'youtubeSearch', 'lofi music', true],
    ['open youtube search lofi music', 'youtubeSearch', 'lofi music', false],
    ['open whatsapp and search Mine', 'whatsappSearch', 'Mine', false],
    ['open google and search for MERN stack tutorials', 'siteSearch', 'MERN stack tutorials', false],
  ];
  for (const [input, kind, query, play] of cases) {
    const parsed = parseFastCommand(input);
    if (!parsed || parsed.kind !== kind) throw new Error(`${input} -> ${JSON.stringify(parsed)}`);
    if (query !== null && parsed.query !== query) throw new Error(`${input} query=${parsed.query}`);
    if (parsed.play !== undefined && parsed.play !== play) throw new Error(`${input} play=${parsed.play}`);
  }
  const negatives = [
    'what is youtube',
    'search for flights to Paris and book the cheapest one',
    'open the youtube video about cats and send it to Mine',
    'delete my account on youtube',
    'explain photosynthesis to me',
  ];
  for (const input of negatives) {
    // WhatsApp-send and trailer commands are handled by earlier parsers, so
    // the fast parser may classify the YouTube-search shape; negatives here
    // are only for inputs no earlier parser claims either.
    if (parseFastCommand(input) !== null && !parseWhatsAppSend(input) && !parseYouTubeTrailerPlay(input)) {
      throw new Error(`should fall through to model loop: ${input} -> ${JSON.stringify(parseFastCommand(input))}`);
    }
  }
});
t('delegated choices fall through to the model instead of literal search', () => {
  const vague = [
    'open youtube and play a song as you like',
    'open youtube and play some music',
    'play something on youtube',
    'open youtube search a song as you like and play it',
    'play any video on youtube',
    'open youtube and play a song',
  ];
  for (const input of vague) {
    if (parseFastCommand(input) !== null) throw new Error(`delegated choice fast-pathed: ${input} -> ${JSON.stringify(parseFastCommand(input))}`);
  }
  const explicit = parseFastCommand('open youtube and play despacito');
  if (!explicit || explicit.kind !== 'youtubeSearch' || explicit.query !== 'despacito' || explicit.play !== true) {
    throw new Error(`explicit play should stay fast: ${JSON.stringify(explicit)}`);
  }
  const prompt = pm.chatSystemPrompt({});
  if (!/meta-instruction/.test(prompt) || !/popular query/.test(prompt)) {
    throw new Error('chat prompt missing delegated-choice guidance');
  }
});
t('delegated YouTube requests get a concrete query before the fast play path', () => {
  const vague = [
    'open youtube and play a song as you like',
    'open youtube and play some music',
    'play something on youtube',
    'open youtube search a song as you like and play it',
    'play any video on youtube',
    'open youtube and play a song',
  ];
  for (const input of vague) {
    if (!parseYouTubeChoicePlay(input)) throw new Error(`choice play not recognized: ${input}`);
  }
  const explicit = [
    'open youtube and play despacito',
    'play shape of you on youtube',
    'play a song called Perfect on youtube',
    'search lofi music on youtube',
    'delete my account and play a song as you like on youtube',
    'play a song as you like',
  ];
  for (const input of explicit) {
    if (parseYouTubeChoicePlay(input)) throw new Error(`should not be choice play: ${input}`);
  }
  const cases = [
    ['{"query":"Shape of You Ed Sheeran"}', 'Shape of You Ed Sheeran'],
    ['Sure! I would pick "Blinding Lights" by The Weeknd.', 'Blinding Lights'],
    ['Search query: Despacito Luis Fonsi', 'Despacito Luis Fonsi'],
    ['Shape of You on YouTube', 'Shape of You'],
    ['a song as you like', ''],
    ['something', ''],
    ['anything you want', ''],
    ['', ''],
  ];
  for (const [raw, expected] of cases) {
    const got = sanitizePickedQuery(raw);
    if (got !== expected) throw new Error(`sanitize(${raw}) = ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
  }
  const fallback = fallbackSearchQuery('open youtube and play a song as you like');
  if (!fallback || /as you like/i.test(fallback)) throw new Error(`bad fallback query: ${fallback}`);
  const varied = fallbackSearchQuery('play a song as you like', [{ role: 'assistant', text: `Now playing: ${fallback}` }]);
  if (varied === fallback) throw new Error('fallback should avoid the just-played choice when possible');
  const videoFallback = fallbackSearchQuery('open youtube and play any video');
  if (!videoFallback || /any video/i.test(videoFallback)) throw new Error(`bad video fallback: ${videoFallback}`);
});
t('whatsapp call request parsed to contact + kind', () => {
  const cases = [
    ['open WhatsApp call Sameer', 'Sameer', 'voice'],
    ['video call Mine on WhatsApp', 'Mine', 'video'],
    ['make a voice call to Sameer Cutm on WhatsApp', 'Sameer Cutm', 'voice'],
    ['call Sameer on WhatsApp', 'Sameer', 'voice'],
  ];
  for (const [input, contact, kind] of cases) {
    const parsed = parseWhatsAppCall(input);
    if (!parsed || parsed.contact !== contact || parsed.kind !== kind) throw new Error(`${input} -> ${JSON.stringify(parsed)}`);
  }
  if (parseWhatsAppCall('open WhatsApp and search Mine') !== null) throw new Error('search-only misread as call');
  if (parseWhatsAppCall('call Sameer') !== null) throw new Error('non-whatsapp call should not parse');
});
t('pasted multi-line commands split into tasks', () => {
  const block = [
    'open youtube search lofi music and play a video',
    'open youtube search avengers doomsday and play the avengers doomsday trailer',
    'open youtube and search payal gaming and play any video of her',
    'open youtube search funny cat videos',
    'play guitar lessons on youtube',
  ].join('\n');
  const parts = splitCommandLines(block);
  if (!parts || parts.length !== 5) throw new Error(JSON.stringify(parts));
  if (parts[1] !== 'open youtube search avengers doomsday and play the avengers doomsday trailer') throw new Error(parts[1]);
  const fastBlock = 'open example.com\nopen youtube\nopen google\nopen wikipedia';
  if (!splitCommandLines(fastBlock) || splitCommandLines(fastBlock).length !== 4) throw new Error('fast block not split');
  if (splitCommandLines('open example.com') !== null) throw new Error('single command should not split');
  if (splitCommandLines('explain this poem:\nroses are red\nviolets are blue') !== null) throw new Error('prose block should not split');
});
t('search query trailing instruction clause cut', () => {
  const cases = [
    ['avengers doomsday and play doomsday trailer', 'avengers doomsday trailer'],
    ['Avengers doomsday and play the Avengers doomsday trailer', 'Avengers doomsday trailer'],
    ['Payal Gaming and play any video of her', 'Payal Gaming'],
    ['Mine then send a massage : time re khaa', 'Mine'],
    ['rock and roll music', 'rock and roll music'],
    ['play guitar lessons for beginners', 'play guitar lessons for beginners'],
  ];
  for (const [raw, expected] of cases) {
    const a = validatePlan([{ action: 'search', query: raw, site: 'youtube' }], {})[0];
    if (a.query !== expected) throw new Error(`${raw} -> ${a.query}, want ${expected}`);
  }
});
t('youtube results navigate URL query cleaned with trailer kept', () => {
  const a = validatePlan([{ action: 'navigate', url: 'https://www.youtube.com/results?search_query=Avengers+doomsday+and+play+the+Avengers+doomsday+trailer' }], {})[0];
  if (!a.target.includes('search_query=Avengers+doomsday+trailer')) throw new Error(a.target);
});
t('youtube trailer request parsed with trailer in query', () => {
  const cases = [
    ['open youtube search  Avengers doomsday  and play the  Avengers doomsday trailer', 'Avengers doomsday trailer'],
    ['open youtube search avengers doomsday and play doomsday trailer', 'avengers doomsday trailer'],
    ['play the Avengers doomsday trailer on youtube', 'Avengers doomsday trailer'],
    ['search for doomsday trailer on youtube and play it', 'doomsday trailer'],
  ];
  for (const [input, query] of cases) {
    const parsed = parseYouTubeTrailerPlay(input);
    if (!parsed || parsed.query !== query) throw new Error(`${input} -> ${JSON.stringify(parsed)}`);
  }
  if (parseYouTubeTrailerPlay('open youtube search payal gaming and play any video') !== null) throw new Error('non-trailer should not parse');
  if (parseYouTubeTrailerPlay('play the avengers trailer on prime video') !== null) throw new Error('non-youtube should not parse');
});
t('trailer goal not reached by non-trailer video title', () => {
  const msg = 'open youtube search Avengers doomsday and play the Avengers doomsday trailer';
  const page = { url: 'https://www.youtube.com/watch?v=YHPw2nPd5Ws', title: 'Avengers Doomsday Every Easter Egg & Secret You Missed (Spoilers) - YouTube' };
  if (goalLooksReached(msg, [{ type: 'openResult', index: 2 }], page)) throw new Error('breakdown video counted as trailer');
  if (!goalLooksReached(msg, [{ type: 'openResult', index: 1 }], { url: page.url, title: 'Avengers: Doomsday | Final Trailer - YouTube' })) throw new Error('real trailer not counted');
  const lofiPage = { url: page.url, title: 'Lofi Zen - Snowcap Trailer Cafe - YouTube' };
  if (goalLooksReached(msg, [{ type: 'openResult', index: 1 }], lofiPage)) throw new Error('unrelated trailer counted');
  const guitarMsg = 'open youtube play guitar lessons';
  if (!goalLooksReached(guitarMsg, [{ type: 'openResult', index: 1 }], { url: page.url, title: 'Guitar Lesson 1 - Absolute Beginner - YouTube' })) throw new Error('guitar video not counted');
});
t('hint after search asks openResult for play requests', () => {
  const msg = 'open youtube search avengers doomsday and play doomsday trailer';
  const plan = [{ type: 'search', query: 'avengers doomsday', site: 'youtube' }];
  if (expectedCallHint(msg, plan[0], plan) !== 'openResult(index=1)') throw new Error('expected openResult hint');
  const first = expectedCallHint(msg, null, []);
  if (!first.startsWith('search(query="avengers doomsday"')) throw new Error(`first hint: ${first}`);
});
t('tool call printed as JSON text is recognized', () => {
  const cases = [
    ['{"name":"search","arguments":{"query":"x","site":"youtube"}}', 'search'],
    ['<tool_call>\n{"name":"openResult","arguments":{"index":1}}\n</tool_call>', 'openResult'],
    ['{"function":{"name":"pressKey","arguments":{"key":"enter"}}}', 'pressKey'],
    ['{"action":"click","target":"Search"}', 'click'],
  ];
  for (const [raw, name] of cases) {
    const call = parseToolCallJson(raw);
    if (!call || call.name !== name) throw new Error(`${raw} -> ${JSON.stringify(call)}`);
  }
  const clickCall = parseToolCallJson('{"action":"click","target":"Search"}');
  if (!clickCall || clickCall.args.target !== 'Search') throw new Error(`action-shape args lost: ${JSON.stringify(clickCall)}`);
  if (parseToolCallJson('just a normal reply about search') !== null) throw new Error('prose misread as call');
  if (parseToolCallJson('{"name":"evilTool","arguments":{}}') !== null) throw new Error('unknown tool accepted');
});
t('calculator requests parse to expression and expected value', () => {
  const cases = [
    ['open calculator.net and calculate 2+2', '2+2', 4],
    ['calculate 45 minus 9', '45-9', 36],
    ['use the calculator to work out 12 * (3 + 4)', '12*(3+4)', 84],
    ['calculate 100 divided by 8', '100/8', 12.5],
  ];
  for (const [input, expr, value] of cases) {
    const parsed = parseCalculatorRequest(input);
    if (!parsed || parsed.expression !== expr || parsed.value !== value) throw new Error(`${input} -> ${JSON.stringify(parsed)}`);
  }
  if (parseCalculatorRequest('open calculator.net') !== null) throw new Error('bare open misread as calculation');
  if (parseCalculatorRequest('calculate the trailer views') !== null) throw new Error('no-expression misread');
  if (evalCalcExpression('2+3*4') !== 14) throw new Error('precedence wrong');
  if (evalCalcExpression('-(5-8)') !== 3) throw new Error('unary/parens wrong');
});
t('textual multi-arg tool call with escaped quotes is recovered', () => {
  const d = textToDecision('type("target: \\"calc\\"", "2+2")');
  if (!d || d.action?.action !== 'type' || d.action?.text !== '2+2') throw new Error(JSON.stringify(d));
  if (!String(d.action.target).includes('calc')) throw new Error(`target lost: ${JSON.stringify(d)}`);
  const multi = textToDecision('type("target: \\"calc\\"", "2+2")\npressKey("enter")');
  if (!multi || multi.action?.action !== 'type') throw new Error(JSON.stringify(multi));
});
t('garbled previous-answer text is not accepted as a query', () => {
  const garbled = 'results for "funny cat videos" are on YouTube. 5. I could not complete "play guitar lessons on youtube": The first result does not match the search';
  if (isCleanQuery(garbled)) throw new Error('garbled text accepted as clean query');
  if (!isCleanQuery('guitar lessons for beginners')) throw new Error('normal query rejected');
  if (parseYouTubeTrailerPlay(`open youtube search ${garbled} and play the trailer`) !== null) throw new Error('trailer parser accepted garbled query');
  if (parseFastCommand(`open youtube search ${garbled} and play it`) !== null) throw new Error('fast parser accepted garbled query');
  let rejected = false;
  try {
    validatePlan([{ action: 'search', query: garbled, site: 'youtube' }], {});
  } catch {
    rejected = true;
  }
  if (!rejected) throw new Error('validator accepted sentence query');
});
t('played video title must match the requested topic', () => {
  if (titleMatchesTopic('quantum basket weaving underwater underwater', 'Underwater | Official Trailer [HD]')) throw new Error('loose underwater match passed');
  if (titleMatchesTopic('zzzqqqxxx nonexistent video 12345', 'Underwater | Official Trailer [HD]')) throw new Error('gibberish query passed');
  if (!titleMatchesTopic('guitar lessons', 'Guitar Lesson 1 - Absolute Beginner')) throw new Error('guitar lessons rejected');
  if (!titleMatchesTopic('avengers doomsday trailer', 'Avengers: Doomsday | Final Trailer')) throw new Error('avengers trailer rejected');
  if (!titleMatchesTopic('lofi music', '1 A.M Study Session [lofi hip hop]')) throw new Error('lofi rejected');
  if (!titleMatchesTopic('play a video', 'Anything At All')) throw new Error('generic play should pass');
});
t('pasted nonsense block splits into three tasks', () => {
  const block = [
    'open youtube search quantum basket weaving underwater underwater and play it',
    'open youtube search zzzqqqxxx nonexistent video 12345 and play it',
    'play the trailer of the movie that has not released yet',
  ].join('\n');
  const parts = splitCommandLines(block);
  if (!parts || parts.length !== 3) throw new Error(JSON.stringify(parts));
});
t('harness helpers: failed-action signature and observation usability', () => {
  const a = validatePlan([{ action: 'click', target: 'Search' }], {})[0];
  const b = validatePlan([{ target: 'Search', action: 'click' }], {})[0];
  if (actionSignature(a) !== actionSignature(b)) throw new Error('signature differs by key order');
  const c = validatePlan([{ action: 'click', target: 'Cancel' }], {})[0];
  if (actionSignature(a) === actionSignature(c)) throw new Error('different actions share signature');
  if (!usableObservation({ url: 'https://www.youtube.com/', elements: ['button: "Search"'] })) throw new Error('usable obs rejected');
  if (usableObservation({ url: 'about:blank', elements: ['button: "X"'] })) throw new Error('blank obs accepted');
  if (usableObservation({ url: 'https://example.com/', elements: [] })) throw new Error('empty obs accepted');
  if (usableObservation(null)) throw new Error('null obs accepted');
});
t('prompts teach label format, verification, and no stale tool names', () => {
  const chatMsgs = pm.buildChatMessages({ history: [], message: 'scroll down' });
  const sys = chatMsgs[0].content;
  if (sys.includes('open_browser')) throw new Error('stale open_browser tool in chat prompt');
  if (!sys.includes('ONLY the quoted label')) throw new Error('label format rule missing');
  if (!sys.includes('Never repeat the identical failed call')) throw new Error('repeat rule missing');
  if (!sys.includes('Typing alone sends nothing')) throw new Error('send-submit rule missing');
  const neo = typeof pm.neoSystemPrompt === 'function' ? pm.neoSystemPrompt() : '';
  if (neo && !neo.includes('ONLY the quoted label')) throw new Error('neo prompt label rule missing');
});
t('textToDecision recovers calls from fallback text', () => {
  const a = textToDecision('{"action":"click","target":"Search"}');
  if (!a || a.action?.action !== 'click' || a.action?.target !== 'Search') throw new Error(JSON.stringify(a));
  const b = textToDecision('{"name":"search","arguments":{"query":"cats"}}');
  if (!b || b.action?.action !== 'search') throw new Error(JSON.stringify(b));
  const c = textToDecision('scroll(direction="down")');
  if (!c || c.action?.action !== 'scroll') throw new Error(JSON.stringify(c));
  const d = textToDecision('{"decision":"done","message":"all done"}');
  if (!d || d.decision !== 'done') throw new Error(JSON.stringify(d));
  if (textToDecision('Just a friendly hello, how can I help?') !== null) throw new Error('prose misread');
});

t('OpenAI-compatible tool_calls are normalized for Groq/OpenAI', () => {
  const echo = { role: 'assistant', content: '', tool_calls: [{ function: { name: 'search', arguments: { query: 'cats', site: 'youtube' } } }] };
  const out = normalizeOpenAIMessages([{ role: 'user', content: 'find cats' }, echo]);
  const call = out[1].tool_calls[0];
  if (call.type !== 'function' || !call.id) throw new Error(`missing id/type: ${JSON.stringify(call)}`);
  if (typeof call.function.arguments !== 'string') throw new Error('arguments must be a JSON string');
  if (call.function.arguments !== '{"query":"cats","site":"youtube"}') throw new Error(call.function.arguments);
  if (typeof echo.tool_calls[0].function.arguments !== 'object') throw new Error('input transcript mutated');
  const alreadyString = normalizeOpenAIMessages([{ role: 'assistant', content: '', tool_calls: [{ id: 'abc', type: 'function', function: { name: 'scroll', arguments: '{"direction":"down"}' } }] }]);
  if (alreadyString[0].tool_calls[0].id !== 'abc' || alreadyString[0].tool_calls[0].function.arguments !== '{"direction":"down"}') throw new Error('existing fields changed');
  if (normalizeOpenAIMessages([{ role: 'user', content: 'hi' }])[0].role !== 'user') throw new Error('user message changed');
});

console.log('--- tools:', tools.map((x) => x.function.name).join(', '));
process.exit(failed ? 1 : 0);
