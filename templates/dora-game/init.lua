local _ENV = Dora

local root = Node()
root:addTo(Director.entry)

local background = DrawNode()
background:addTo(root)
background:drawDot(Vec2(0, 0), 4000, Color(24, 32, 48, 255))

local title = Label("sarasa-mono-sc-regular", 48)
title.text = "Hello, Dora!"
title.color = Color(255, 255, 255, 255)
title.position = Vec2(0, 40)
title:addTo(root)

local hint = Label("sarasa-mono-sc-regular", 22)
hint.text = "Tap anywhere"
hint.color = Color(160, 200, 255, 255)
hint.position = Vec2(0, -40)
hint:addTo(root)

local taps = 0
root:onTapped(function()
  taps = taps + 1
  hint.text = "taps: " .. taps
end)
