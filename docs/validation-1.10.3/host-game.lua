local _ENV = Dora

-- 黄昏赛马场 — a compact horse-racing game for Dora SSR.
-- Everything is drawn procedurally: no image or audio assets required.

local DESIGN_W, DESIGN_H = 1280, 720
local FONT = "sarasa-mono-sc-regular"
local START_X, FINISH_X = -520, 468
local TRACK_L, TRACK_R = -598, 598
local LANE_TOP, LANE_H, LANE_GAP = 264, 44, 3
local BETS = { 25, 50, 100, 250 }
local MIN_BET = 25

local C = {
	bgTop = Color(23, 33, 56, 255),
	bgBottom = Color(9, 13, 22, 255),
	panel = Color(23, 33, 52, 255),
	panelBorder = Color(45, 66, 98, 255),
	laneA = Color(31, 46, 71, 255),
	laneB = Color(26, 39, 61, 255),
	text = Color(238, 244, 255, 255),
	dim = Color(148, 166, 194, 255),
	gold = Color(245, 197, 91, 255),
	green = Color(108, 224, 152, 255),
	red = Color(255, 122, 122, 255),
	card = Color(27, 41, 66, 255),
	cardBorder = Color(44, 64, 95, 255),
	cardSel = Color(52, 76, 116, 255),
	chipOff = Color(37, 51, 76, 255),
	dark = Color(18, 23, 33, 255),
}

-- chance is the real win probability; odds is what a winning bet pays.
local HORSE_DEFS = {
	{ name = "闪电", stars = 5, chance = 0.30, odds = 3.3, color = Color(247, 196, 86, 255), dark = Color(166, 114, 36, 255), silk = Color(255, 238, 186, 255) },
	{ name = "疾风", stars = 4, chance = 0.24, odds = 4.2, color = Color(94, 166, 255, 255), dark = Color(42, 94, 162, 255), silk = Color(222, 240, 255, 255) },
	{ name = "赤焰", stars = 3, chance = 0.19, odds = 5.3, color = Color(247, 112, 92, 255), dark = Color(166, 56, 50, 255), silk = Color(255, 216, 202, 255) },
	{ name = "幻影", stars = 2, chance = 0.15, odds = 6.7, color = Color(172, 134, 255, 255), dark = Color(101, 70, 168, 255), silk = Color(230, 214, 255, 255) },
	{ name = "青雷", stars = 1, chance = 0.12, odds = 8.3, color = Color(92, 220, 172, 255), dark = Color(42, 136, 106, 255), silk = Color(212, 255, 240, 255) },
}

local state = "bet" -- bet | race | result
local balance = 500
local selected = 1
local bet = 50
local rounds = 1
local winnerIdx = nil
local finishTimer = 0
local raceClock = 0
local timeNow = 0

-- Dora exposes a per-run seed; use it so reloads do not replay the same race.
if App and App.seed then
	math.randomseed(App.seed)
end

local root = Node()
root.size = Size(DESIGN_W, DESIGN_H)
root.anchor = Vec2(0.5, 0.5)
root.position = Vec2(0, 0)
root:addTo(Director.entry)

-- Children live in a centered design-space container. The root keeps a
-- screen-sized hit box while the container maps design (0,0) to the view center.
local content = Node()
content.position = Vec2(DESIGN_W / 2, DESIGN_H / 2)
content:addTo(root)

local function fit()
	local vs = View.size
	if vs.width > 0 and vs.height > 0 then
		Director.currentCamera.zoom = math.min(vs.width / DESIGN_W, vs.height / DESIGN_H)
	end
end
fit()
local lastViewW, lastViewH = -1, -1
Director.entry:onAppChange(function(name)
	if name == "Size" then
		fit()
	end
end)

local function addLabel(parent, text, x, y, size, color, align)
	local label = Label(FONT, size)
	if not label then
		error("missing font: " .. FONT)
	end
	label.text = text
	label.color = color
	label.anchor = Vec2(align or 0.5, 0.5)
	label.position = Vec2(x, y)
	label:addTo(parent)
	return label
end

local function inRect(x, y, w, h, px, py)
	return px >= x - w / 2 and px <= x + w / 2 and py >= y - h / 2 and py <= y + h / 2
end

-- ---------------------------------------------------------------- background

local bg = DrawNode()
bg:addTo(content, -10)
bg:drawRect(Rect(-2000, -2000, 4000, 4000), C.bgBottom)
local bands = 18
for i = 0, bands - 1 do
	local t = i / (bands - 1)
	local r = math.floor(23 + (9 - 23) * t)
	local g = math.floor(33 + (13 - 33) * t)
	local b = math.floor(56 + (22 - 56) * t)
	bg:drawRect(Rect(-2000, 360 - (i + 1) * 40, 4000, 41), Color(r, g, b, 255))
end

local track = DrawNode()
track:addTo(content, -5)

local laneY = {}
for i = 1, 5 do
	laneY[i] = LANE_TOP - (i - 1) * (LANE_H + LANE_GAP) - LANE_H / 2
end

-- header
addLabel(content, "黄昏赛马场", -600, 320, 46, C.gold, 0)
addLabel(content, "DORA DERBY", -362, 310, 16, C.dim, 0)
local roundLabel = addLabel(content, "第 1 场", 0, 318, 22, C.dim, 0.5)
local balanceLabel = addLabel(content, "余额 500 金币", 600, 318, 30, C.text, 1)

-- track panel and lanes
track:drawRoundedRect(Rect(-610, 20, 1220, 252), 22, C.panel, 1.5, C.panelBorder)
for i = 1, 5 do
	local y = laneY[i]
	local fill = (i % 2 == 1) and C.laneA or C.laneB
	track:drawRoundedRect(Rect(TRACK_L + 10, y - LANE_H / 2, TRACK_R - TRACK_L - 20, LANE_H), 9, fill)
end

-- start line and checkered finish line
for y = 34, 260, 12 do
	track:drawDot(Vec2(-556, y), 1.6, Color(200, 214, 235, 90))
end
for row = 0, 22 do
	for col = 0, 1 do
		local px = 492 + col * 10
		local py = 34 + row * 10
		local light = ((row + col) % 2) == 0
		track:drawRect(Rect(px, py, 10, 10), light and Color(240, 242, 248, 240) or Color(56, 62, 78, 240))
	end
end
addLabel(content, "FINISH", 502, 284, 14, C.dim, 0.5)

for i = 1, 5 do
	addLabel(content, tostring(i), -586, laneY[i], 15, C.dim, 0.5)
end

-- ------------------------------------------------------------------- horses

local horsesRoot = Node()
horsesRoot:addTo(content, 2)

local horses = {}
for i, def in ipairs(HORSE_DEFS) do
	local node = Node()
	node.position = Vec2(START_X, laneY[i])
	node:addTo(horsesRoot)
	local art = DrawNode()
	art.scaleX = 0.78
	art.scaleY = 0.78
	art:addTo(node)
	addLabel(node, tostring(i), 0, 5, 13, C.dark, 0.5)
	horses[i] = {
		index = i,
		hist = def,
		node = node,
		art = art,
		progress = 0,
		phase = i * 0.7,
		finishTime = 7,
		curve = 1,
		surgePhase = 0,
	}
end

-- -------------------------------------------------------------------- cards

local cardsRoot = Node()
cardsRoot:addTo(content, 3)
local cards = {}
for i, h in ipairs(horses) do
	local card = Node()
	card.position = Vec2(-480 + (i - 1) * 240, -45)
	card:addTo(cardsRoot)
	local bgNode = DrawNode()
	bgNode:addTo(card)
	card.bg = bgNode
	local dot = DrawNode()
	dot:addTo(card)
	dot:drawDot(Vec2(-96, 18), 8, h.hist.color)
	addLabel(card, h.hist.name, -80, 18, 28, h.hist.color, 0)
	addLabel(card, string.format("赔率 %.1fx", h.hist.odds), -80, -18, 19, C.dim, 0)
	addLabel(card, string.format("速度 %d/5", h.hist.stars), 92, -18, 17, C.dim, 1)
	card.pick = addLabel(card, "已选", 92, 18, 16, C.gold, 1)
	card.index = i
	cards[i] = card
end

-- ------------------------------------------------------------ betting strip

local betRoot = Node()
betRoot:addTo(content, 3)
addLabel(betRoot, "下注", -560, -160, 26, C.text, 0)

local chips = {}
for i, amount in ipairs(BETS) do
	local chip = Node()
	chip.position = Vec2(-450 + (i - 1) * 120, -160)
	chip:addTo(betRoot)
	local bgNode = DrawNode()
	bgNode:addTo(chip)
	chip.bg = bgNode
	chip.label = addLabel(chip, tostring(amount), 0, -2, 24, C.text, 0.5)
	chip.amount = amount
	chips[i] = chip
end

local summaryLabel = addLabel(betRoot, "", 110, -142, 22, C.gold, 0.5)
local payoutLabel = addLabel(betRoot, "", 110, -174, 17, C.dim, 0.5)

local startNode = Node()
startNode.position = Vec2(410, -158)
startNode:addTo(betRoot)
local startBg = DrawNode()
startBg:addTo(startNode)
local startLabel = addLabel(startNode, "开 赛", 0, -2, 34, C.dark, 0.5)

local statusLabel = addLabel(content, "", 0, -232, 22, C.dim, 0.5)
addLabel(content, "先选马，再选下注额；押中按赔率结算，余额保留到下一局", 0, -282, 17, C.dim, 0.5)

-- ------------------------------------------------------------- result panel

local overlay = Node()
overlay:addTo(content, 20)
overlay.visible = false
local dim = DrawNode()
dim:addTo(overlay)
dim:drawRect(Rect(-2000, -2000, 4000, 4000), Color(6, 9, 16, 205))
local panel = DrawNode()
panel:addTo(overlay)
panel:drawRoundedRect(Rect(-390, -248, 780, 496), 26, Color(23, 34, 54, 255), 2, C.gold)
addLabel(overlay, "RACE RESULT", 0, 198, 18, C.dim, 0.5)
addLabel(overlay, "冠 军", 0, 158, 24, C.dim, 0.5)
local champLabel = addLabel(overlay, "", 0, 106, 60, C.gold, 0.5)
local divider = DrawNode()
divider:addTo(overlay)
divider:drawSegment(Vec2(-300, 58), Vec2(300, 58), 1, C.panelBorder)
local betInfoLabel = addLabel(overlay, "", 0, 22, 23, C.text, 0.5)
local outcomeLabel = addLabel(overlay, "", 0, -32, 34, C.green, 0.5)
local resultBalanceLabel = addLabel(overlay, "", 0, -88, 26, C.text, 0.5)

local replayNode = Node()
replayNode.position = Vec2(0, -160)
replayNode:addTo(overlay)
local replayBg = DrawNode()
replayBg:addTo(replayNode)
replayBg:drawRoundedRect(Rect(-150, -36, 300, 72), 18, C.gold, 1.5, Color(255, 228, 164, 255))
addLabel(replayNode, "再玩一局", 0, -2, 30, C.dark, 0.5)
addLabel(overlay, "点击按钮开始下一场，余额继续保留", 0, -220, 16, C.dim, 0.5)

-- ------------------------------------------------------------------ drawing

local function drawHorseArt(h)
	local art = h.art
	local running = state == "race"
	local body, dark, silk = h.hist.color, h.hist.dark, h.hist.silk
	local swing = running and math.sin(h.phase) * 7 or 0
	local swing2 = running and math.sin(h.phase + math.pi) * 7 or 0
	art:clear()
	-- tail
	art:drawPolyline({ Vec2(-19, 4), Vec2(-29, 11), Vec2(-36, 8), Vec2(-42, 13) }, 2.6, dark)
	-- hind legs
	art:drawSegment(Vec2(-9, -8), Vec2(-9 + swing2 * 0.6, -20), 2.6, dark)
	art:drawSegment(Vec2(-9 + swing2 * 0.6, -20), Vec2(-9 + swing2, -31), 2.2, dark)
	-- front legs
	art:drawSegment(Vec2(11, -8), Vec2(11 + swing * 0.6, -20), 2.6, dark)
	art:drawSegment(Vec2(11 + swing * 0.6, -20), Vec2(11 + swing, -31), 2.2, dark)
	-- body, neck, head
	art:drawEllipse(Vec2(0, 0), 21, 11, body)
	art:drawPolygon({ Vec2(13, 7), Vec2(21, 19), Vec2(27, 16), Vec2(21, 1) }, body)
	art:drawEllipse(Vec2(30, 18), 8, 5.5, body)
	art:drawEllipse(Vec2(37, 15), 4.5, 3.4, dark)
	art:drawPolygon({ Vec2(25, 22), Vec2(27, 29), Vec2(30, 23) }, body)
	art:drawDot(Vec2(32, 20), 1.4, Color(26, 20, 20, 255))
	-- saddle
	art:drawRoundedRect(Rect(-9, 2, 18, 10), 3, Color(70, 44, 30, 255))
	-- jockey
	art:drawSegment(Vec2(-4, 9), Vec2(9, 14), 2.2, silk)
	art:drawRoundedRect(Rect(-5, 9, 10, 11), 2, silk)
	art:drawDot(Vec2(1, 23), 4.2, Color(242, 214, 182, 255))
	art:drawRoundedRect(Rect(-5, 26, 11, 4), 2, silk)
	-- dust trail
	if running then
		local t = timeNow * 10 + h.index
		for k = 1, 3 do
			local alpha = math.floor(80 - k * 20)
			art:drawDot(Vec2(-40 - k * 7, -24 + math.sin(t + k) * 2), 2.2 - k * 0.4, Color(190, 160, 120, alpha))
		end
	end
end

local function drawCard(card)
	local bgNode = card.bg
	bgNode:clear()
	local isSelected = card.index == selected
	if state ~= "bet" then
		if isSelected then
			bgNode:drawRoundedRect(Rect(-112, -46, 224, 92), 14, Color(38, 56, 86, 255), 2, Color(120, 90, 35, 255))
		else
			bgNode:drawRoundedRect(Rect(-112, -46, 224, 92), 14, Color(22, 31, 48, 255), 1, C.cardBorder)
		end
	elseif isSelected then
		bgNode:drawRoundedRect(Rect(-112, -46, 224, 92), 14, C.cardSel, 2.5, C.gold)
	else
		bgNode:drawRoundedRect(Rect(-112, -46, 224, 92), 14, C.card, 1.5, C.cardBorder)
	end
end

local function drawChip(chip)
	local affordable = chip.amount <= balance
	local isSelected = chip.amount == bet
	chip.bg:clear()
	if isSelected then
		chip.bg:drawRoundedRect(Rect(-51, -27, 102, 54), 12, C.gold, 1.5, Color(255, 228, 164, 255))
		chip.label.color = C.dark
	elseif affordable then
		chip.bg:drawRoundedRect(Rect(-51, -27, 102, 54), 12, C.chipOff, 1.5, C.cardBorder)
		chip.label.color = C.text
	else
		chip.bg:drawRoundedRect(Rect(-51, -27, 102, 54), 12, Color(27, 34, 48, 255), 1, Color(54, 64, 82, 255))
		chip.label.color = Color(96, 106, 124, 255)
	end
end

local function drawStartButton()
	startBg:clear()
	if state == "race" then
		startBg:drawRoundedRect(Rect(-160, -40, 320, 80), 18, C.chipOff, 1.5, C.cardBorder)
		startLabel.text = "比赛中…"
		startLabel.color = C.dim
	elseif bet <= balance then
		startBg:drawRoundedRect(Rect(-160, -40, 320, 80), 18, C.gold, 1.5, Color(255, 228, 164, 255))
		startLabel.text = "开 赛"
		startLabel.color = C.dark
	else
		startBg:drawRoundedRect(Rect(-160, -40, 320, 80), 18, C.chipOff, 1.5, C.cardBorder)
		startLabel.text = "开 赛"
		startLabel.color = C.dim
	end
end

local function statusText(text, color)
	statusLabel.text = text
	statusLabel.color = color or C.dim
end

local refreshUI
refreshUI = function()
	balanceLabel.text = string.format("余额 %d 金币", balance)
	roundLabel.text = string.format("第 %d 场", rounds)
	for _, card in ipairs(cards) do
		drawCard(card)
		card.pick.visible = (card.index == selected and state == "bet")
	end
	for _, chip in ipairs(chips) do
		drawChip(chip)
	end
	drawStartButton()
	local h = horses[selected]
	summaryLabel.text = string.format("押注 %s · %d 金币", h.hist.name, bet)
	payoutLabel.text = string.format("押中返还约 %d 金币", math.floor(bet * h.hist.odds + 0.5))
end

local function resetHorses()
	for i, h in ipairs(horses) do
		h.progress = 0
		h.phase = i * 0.7
		h.node.position = Vec2(START_X, laneY[i])
	end
end

local function settle()
	state = "result"
	local picked = horses[selected]
	local winner = horses[winnerIdx]
	local won = winnerIdx == selected
	local payout = 0
	if won then
		payout = math.floor(bet * picked.hist.odds + 0.5)
		balance = balance + payout
		outcomeLabel.text = string.format("押中！返还 %d 金币", payout)
		outcomeLabel.color = C.green
	else
		outcomeLabel.text = string.format("未押中，损失 %d 金币", bet)
		outcomeLabel.color = C.red
	end
	champLabel.text = winner.hist.name
	betInfoLabel.text = string.format("本局下注 %s · %d 金币　|　冠军 %s", picked.hist.name, bet, winner.hist.name)
	resultBalanceLabel.text = string.format("当前余额 %d 金币", balance)
	overlay.visible = true
	statusText(won and "恭喜押中！" or "本场结束，再来一局", won and C.green or C.dim)
	refreshUI()
end

local function startRace()
	if state ~= "bet" then
		return
	end
	if bet > balance then
		statusText("余额不足，请选择更小的下注额", C.red)
		return
	end
	balance = balance - bet
	winnerIdx = nil
	finishTimer = 0
	resetHorses()

	-- Draw the champion from the advertised probabilities, then stage a race
	-- that delivers that result with lead changes along the way.
	local roll = math.random()
	local acc = 0
	local champ = #horses
	for i, h in ipairs(horses) do
		acc = acc + h.hist.chance
		if roll <= acc then
			champ = i
			break
		end
	end
	local champTime = 6.4 + math.random() * 0.9
	for i, h in ipairs(horses) do
		h.surgePhase = math.random() * math.pi * 2
		if i == champ then
			h.finishTime = champTime
			h.curve = 1.18 + math.random() * 0.30 -- slow start, late surge
		else
			h.finishTime = champTime + 0.30 + math.random() * 0.90
			h.curve = 0.82 + math.random() * 0.30
		end
	end
	raceClock = 0
	state = "race"
	statusText(string.format("比赛开始！为 %s 加油！", horses[selected].hist.name), C.gold)
	refreshUI()
end

local function replay()
	state = "bet"
	overlay.visible = false
	winnerIdx = nil
	finishTimer = 0
	resetHorses()
	rounds = rounds + 1
	if balance < MIN_BET then
		balance = balance + 100
		statusText("余额不足最小下注，已发放 100 金币补助", C.gold)
	else
		statusText("选择赛马和下注金额，然后开赛", C.dim)
	end
	if bet > balance then
		bet = MIN_BET
		for _, amount in ipairs(BETS) do
			if amount <= balance then
				bet = amount
			end
		end
	end
	refreshUI()
end

-- -------------------------------------------------------------------- input

root:onTapped(function(touch)
	-- Root local space runs 0..1280 x 0..720; design space is centered.
	local p = touch.location
	local px, py = p.x - DESIGN_W / 2, p.y - DESIGN_H / 2
	if state == "bet" then
		for i = 1, #cards do
			local cx = -480 + (i - 1) * 240
			if inRect(cx, -45, 224, 92, px, py) then
				selected = i
				statusText(string.format("已选择 %s · 赔率 %.1fx · 速度 %d/5", horses[i].hist.name, horses[i].hist.odds, horses[i].hist.stars), C.text)
				refreshUI()
				return
			end
		end
		for _, chip in ipairs(chips) do
			local cx = chip.position.x
			if inRect(cx, -160, 102, 54, px, py) then
				if chip.amount <= balance then
					bet = chip.amount
					statusText(string.format("本局下注 %d 金币", bet), C.text)
				else
					statusText("余额不足，无法下注这个金额", C.red)
				end
				refreshUI()
				return
			end
		end
		if inRect(410, -158, 320, 80, px, py) then
			startRace()
		end
	elseif state == "result" then
		if inRect(0, -160, 300, 72, px, py) then
			replay()
		end
	end
end)

-- ------------------------------------------------------------------- update

local function raceStep(dt)
	raceClock = raceClock + dt
	for i, h in ipairs(horses) do
		local t = math.min(1, raceClock / h.finishTime)
		if t >= 1 then
			h.progress = 1
			if winnerIdx == nil then
				winnerIdx = i
				statusText(string.format("%s 率先冲线！", h.hist.name), C.gold)
			end
		else
			local eased = t ^ h.curve
			eased = eased + 0.045 * math.sin(math.pi * t) * math.sin(raceClock * 2.2 + h.surgePhase)
			-- stay behind the line until this horse's own finish time
			h.progress = math.max(h.progress, math.min(0.998, eased))
		end
	end

	if winnerIdx ~= nil then
		finishTimer = finishTimer + dt
		if finishTimer >= 0.8 then
			settle()
		end
	else
		local leader = horses[1]
		for _, h in ipairs(horses) do
			if h.progress > leader.progress then
				leader = h
			end
		end
		statusLabel.text = string.format("比赛进行中 · %s 领先", leader.hist.name)
		statusLabel.color = C.gold
	end
end

root:onUpdate(function(dt)
	local vs = View.size
	if vs.width ~= lastViewW or vs.height ~= lastViewH then
		lastViewW, lastViewH = vs.width, vs.height
		fit()
	end
	timeNow = timeNow + dt
	if state == "race" then
		raceStep(dt)
	end
	for i, h in ipairs(horses) do
		local targetX = START_X + (FINISH_X - START_X) * h.progress
		h.node.x = targetX
		local bob = 0
		if state == "race" then
			h.phase = h.phase + dt * 11
			bob = math.sin(h.phase) * 1.6
		end
		h.node.y = laneY[i] + bob
		drawHorseArt(h)
	end
end)

-- -------------------------------------------------------------------- boot

statusText("选择一匹赛马，挑选下注金额，然后点击「开赛」", C.dim)
refreshUI()
