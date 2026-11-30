import json,random,time
random.seed(7)
def uid(): return ''.join(random.choice('abcdefghijklmnopqrstuvwxyz0123456789') for _ in range(7))
NOW=int(time.time()*1000)
def chk(items): return {'id':uid(),'t':'check','items':[{'id':uid(),'text':t,'done':d} for t,d in items]}
def h(t): return {'id':uid(),'t':'h','text':t}
def p(t): return {'id':uid(),'t':'p','text':t}
def dl(title,date): return {'id':uid(),'t':'dl','title':title,'date':date,'time':'','start':NOW-86400000*5,'pin':True}
def card(x,y,color,title,blocks,**k):
    c={'id':uid(),'type':'card','x':x,'y':y,'color':color,'title':title,'blocks':blocks,'layout':'vertical','min':False};c.update(k);return c
def gal(x,y,title,imgs,tags):
    return {'id':uid(),'type':'gallery','x':x,'y':y,'title':title,'tags':[{'id':uid(),'text':t} for t in tags],'images':[{'id':uid(),'src':'backgrounds/'+s+'.jpg','cap':c} for s,c in imgs],'min':False}
def text(x,y,kind,body,**k):
    c={'id':uid(),'type':'text','kind':kind,'x':x,'y':y,'body':body};c.update(k);return c
def widget(x,y,kind,**k):
    c={'id':uid(),'type':'widget','kind':kind,'x':x,'y':y};c.update(k);return c
def link(a,b,fs='r',ts='l',label='',col='#378add',dash=False):
    return {'id':uid(),'from':a['id'],'fromSide':fs,'to':b['id'],'toSide':ts,'shape':'curve','dash':dash,'w':'l','col':col,'label':label}

# ---- Board A: client work (light, lake wallpaper)
a_title=text(60,10,'headline','Aurora Studio',col='#111111',fs='xl')
a_brief=card(60,130,'blue','Client brief',[p('Boutique coffee roaster in Dhaka. Warm, minimal, earthy. Launching two blends in January.'),chk([('Moodboard & references',True),('Three logo directions',True),('Colour palette & type',False),('Packaging mockups',False),('Final delivery',False)]),dl('Final delivery','2026-12-12')])
a_gal=gal(420,100,'Moodboard',[('autumn','Warm light'),('dunes','Soft sand tones'),('forest','Deep greens'),('lake','Calm water')],['earthy','minimal','coffee'])
a_logo=card(420,720,'pink','Logo directions',[h('Option B - the winner'),p('Rounded wordmark with a small steam curl. Works at 16px and on kraft paper.'),chk([('Client feedback received',True),('Export SVG + PNG',False)])])
a_pal=card(760,720,'green','Palette',[h('Roast · Cream · Moss'),p('#3b2a20  ·  #f1e6d3  ·  #6d7f4f  ·  #c9743a. Headings in a friendly rounded sans.')])
a_clock=widget(1010,60,'clock');a_cal=widget(1220,60,'calendar')
a_note=text(1040,300,'comment','Client loves option B!',tint='green')
A=dict(cards=[a_title,a_brief,a_gal,a_logo,a_pal,a_clock,a_cal,a_note],links=[link(a_brief,a_gal,label='inspires',col='#f08c00'),link(a_gal,a_logo,fs='b',ts='t',label='leads to',col='#378add'),link(a_logo,a_pal,label='pairs with',col='#7c4dff',dash=True)],view=dict(x=30,y=20,k=0.74),bg=dict(kind='image',id='graphite',color='#322259',img='backgrounds/lake.jpg',blur=0,dots=False,dark=False,darkUI=False,squares=False))

# ---- Board B: art collection (dark UI, forest wallpaper)
b_title=text(60,10,'headline','Art collection',col='#ffffff',fs='xl')
b_gal=gal(60,130,'Landscapes',[('snow','Winter silence'),('waterfall','Veil'),('lofoten','Lofoten dawn'),('beach','Low tide')],['photography','prints'])
b_plan=card(640,130,'purple','Exhibition plan',[p('Small gallery show, 12 pieces, opening night in January.'),chk([('Select 12 prints',True),('Frame & mount',False),('Invitations out',False),('Hang day',False)])])
b_buy=card(640,620,'yellow','Collectors',[h('Interested buyers'),p('Mina R. - Lofoten dawn (A2)\nTarek H. - Veil (A3)\nStudio Nilay - set of three')])
b_gal2=gal(960,130,'Studies',[('autumn','Amber'),('dunes','Dune lines')],['sketches'])
b_quote=widget(980,560,'quote',qi=2);b_pomo=widget(1350,130,'pomo',mode='focus',dur=1500000,left=1500000,run=False,cnt=2)
B=dict(cards=[b_title,b_gal,b_plan,b_buy,b_gal2,b_quote,b_pomo],links=[link(b_gal,b_plan,label='selection',col='#ffffff'),link(b_plan,b_buy,fs='b',ts='t',label='sales',col='#f08c00',dash=True)],view=dict(x=30,y=20,k=0.74),bg=dict(kind='image',id='graphite',color='#322259',img='backgrounds/forest.jpg',blur=0,dots=False,dark=True,darkUI=True,squares=False))

# ---- Board C: travel moodboard (translucent)
c_title=text(60,10,'headline','Norway trip',col='#ffffff',fs='xl')
c_gal=gal(60,130,'Places',[('lofoten','Lofoten'),('waterfall','Waterfall hike'),('snow','Snow day'),('lake','Mountain lake')],['trip','2027'])
c_pack=card(640,130,'blue','Packing list',[chk([('Waterproof jacket',True),('Hiking boots',True),('Camera + spare battery',False),('Thermal layers',False),('Offline maps',False)])])
c_plan=card(960,130,'green','Itinerary',[h('7 days'),p('Day 1-2 Tromsø · Day 3-5 Lofoten · Day 6 waterfall trail · Day 7 fly home.'),dl('Departure','2027-02-04')])
c_clock=widget(640,620,'clock');c_cal=widget(860,620,'calendar')
C=dict(cards=[c_title,c_gal,c_pack,c_plan,c_clock,c_cal],links=[link(c_gal,c_plan,fs='r',ts='l',label='route',col='#ffffff')],view=dict(x=30,y=20,k=0.74),bg=dict(kind='image',id='graphite',color='#322259',img='backgrounds/waterfall.jpg',blur=0,dots=False,dark=False,darkUI=False,squares=False))

# ---- Board D: minimal white
d_title=text(120,60,'headline','This week',col='#111111',fs='xl')
d_today=card(120,180,'gray','Today',[chk([('Review the brand brief',True),('Reply to Mina',False),('Export final logos',False)])])
d_notes=card(460,180,'gray','Notes',[p('Keep it simple. One window per idea, wires only where it helps.')])
d_clock=widget(800,180,'clock')
D=dict(cards=[d_title,d_today,d_notes,d_clock],links=[link(d_today,d_notes,label='context',col='#111111')],view=dict(x=20,y=20,k=0.9),bg=dict(kind='preset',id='mist',color='#ffffff',img='',blur=0,dots=False,dark=False,darkUI=False,squares=False))
# ---- Board E: minimal paper
e_title=text(120,60,'headline','Reading list',col='#111111',fs='xl')
e_read=card(120,180,'gray','To read',[chk([('Design of Everyday Things',True),('The Pattern on the Stone',False),('Ways of Seeing',False),('Steal Like an Artist',False)])])
e_quote=widget(460,180,'quote',qi=4)
e_cm=text(470,420,'comment','Finish one by Friday',tint='blue')
E=dict(cards=[e_title,e_read,e_quote,e_cm],links=[],view=dict(x=20,y=20,k=0.9),bg=dict(kind='preset',id='aurora',color='#ffffff',img='',blur=0,dots=False,dark=False,darkUI=False,squares=False))

# ---- Board F: full client project, lots of information
f_title=text(60,30,'headline','Meridian',col='#111111',fs='xl')
f1=card(60,170,'blue','Client brief',[p('Meridian Hotel, 42 rooms, Cox\'s Bazar. Relaunch as a calm, modern seaside stay for couples and remote workers.'),chk([('Kick-off call',True),('Brand audit',True),('Competitor review',True),('Positioning statement',False),('Sign-off on direction',False)])])
f2=card(350,170,'green','Timeline',[dl('Concept presentation','2026-12-08'),chk([('Week 1 · discovery',True),('Week 2 · concepts',True),('Week 3 · refinement',False),('Week 4 · rollout kit',False)])])
f3=gal(640,150,'Moodboard · coast',[('beach','Golden hour'),('lake','Still water'),('dunes','Warm sand'),('lofoten','Cool evenings')],['coastal','calm','natural'])
f4=card(1190,170,'pink','Palette & type',[h('Sea Salt · Driftwood · Dusk'),p('#f4efe6  ·  #b9a58b  ·  #2e4a62  ·  #e0905c\nHeadings: rounded sans. Body: humanist serif.'),chk([('Contrast checked (AA)',True),('Licence for fonts',False)])])
f5=card(1480,170,'yellow','Budget',[h('Total ৳ 4,20,000'),p('Identity 1,60,000\nSignage 1,10,000\nWebsite 90,000\nPrint & misc 60,000'),dl('Invoice 2 due','2026-12-15')])
f6=card(1770,170,'purple','Contacts',[h('Team'),p('Rafi Ahmed · owner\nSadia K. · marketing\nTanvir · architect\nMeghla · print vendor\nLeila · photographer')])
f7=widget(700,62,'clock');f8=widget(960,62,'calendar');f9=widget(1205,420,'pomo',mode='focus',dur=1500000,left=1500000,run=False,cnt=3)
f10=card(60,780,'gray','Meeting notes · Nov 24',[p('Owner wants less "resort", more "retreat".\nKeep the shell motif but simplify.\nSignage must read from the road at night.\nAvoid pure white - too clinical.'),chk([('Send revised wordmarks',False),('Book photographer',True)])])
f11=card(350,780,'blue','Deliverables',[chk([('Logo suite (SVG, PNG)',True),('Brand guidelines PDF',False),('Room key cards',False),('Menus & stationery',False),('Signage drawings',False),('Social templates',False)])])
f12=gal(640,780,'Signage references',[('forest','Arrival path'),('autumn','Warm lighting'),('waterfall','Texture'),('snow','Minimal type')],['signage','night'])
f13=card(1190,830,'pink','Feedback · round 2',[p('"Love the colour story. Wordmark feels a little thin at small sizes."'),chk([('Thicken wordmark 8%',True),('Test 16px favicon',False),('Share updated deck',False)])])
f14=card(1480,830,'yellow','Risks',[h('Watch list'),p('Sign-off delays could push signage past the Jan opening.\nPrint vendor lead time: 3 weeks.')])
f15=card(1770,830,'green','Next steps',[chk([('Present concept B',False),('Collect feedback',False),('Lock palette',False)]),dl('Opening day','2027-01-18')])
c1=text(560,560,'comment','Client approved the palette!',tint='green')
c2=text(1130,590,'comment','Need font licence quote',tint='yellow')
c3=text(1700,630,'comment','Waiting on Tanvir\'s drawings',tint='blue')
F=dict(cards=[f_title,f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13,f14,f15,c1,c2,c3],links=[link(f1,f2,label='plan',col='#378add'),link(f2,f3,label='mood',col='#f08c00'),link(f3,f4,label='palette',col='#7c4dff'),link(f4,f5,label='scope',col='#378add',dash=True),link(f10,f11,label='tasks',col='#2f9e44'),link(f11,f12,label='refs',col='#f08c00'),link(f13,f14,label='risk',col='#7c4dff',dash=True),link(f14,f15,label='then',col='#378add')],view=dict(x=70,y=10,k=0.6),bg=dict(kind='preset',id='mist',color='#ffffff',img='',blur=0,dots=False,dark=False,darkUI=False,squares=False))

boards=[('bshotA','Aurora Studio · Brand identity',A),('bshotB','Art collection · 2026',B),('bshotC','Travel moodboard · Norway',C),('bshotD','Weekly focus · minimal',D),('bshotE','Reading list · paper',E),('bshotF','Meridian Hotel · Rebrand',F)]
idx=[dict(id=i,name=n,created=NOW-86400000*9,updated=NOW-k*3600000) for k,(i,n,_) in enumerate(boards)]
json.dump(dict(idx=idx,boards={i:d for i,_,d in boards}),open('build/demo-data.json','w'))
print('ok')
