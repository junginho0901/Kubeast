(function () {
  'use strict'
  var root = document.documentElement
  var still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  var titles = {
    en: 'Kubeast: Kubernetes console with AI that reads your clusters',
    ko: 'Kubeast — 클러스터를 읽는 AI를 갖춘 Kubernetes 콘솔',
  }
  // Each clip's step marks in seconds, written by scripts/site-media.sh from the recording scripts.
  var STEPS = window.KUBEAST_STEPS || {}

  // Language: the docs links follow it (English docs/, Korean docs/ko/).
  function setLang(lang) {
    root.lang = lang
    document.title = titles[lang]
  }
  setLang(root.lang)
  document.getElementById('lang-toggle').addEventListener('click', function () {
    var next = root.lang === 'ko' ? 'en' : 'ko'
    setLang(next)
    try { localStorage.setItem('kubeast-site-lang', next) } catch (e) {}
  })

  var header = document.getElementById('top')
  var onScroll = function () { header.classList.toggle('scrolled', window.scrollY > 8) }
  window.addEventListener('scroll', onScroll, { passive: true })
  onScroll()

  if (window.KubeastParticles) window.KubeastParticles.mount(document.getElementById('particles'))

  document.querySelectorAll('button[data-copy], [data-copy-tab]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var text = btn.dataset.copy
      if (btn.hasAttribute('data-copy-tab')) {
        var panel = document.querySelector('.tab-panel.active code')
        text = panel.textContent.replace(/^\$ /gm, '').replace(/\s+# .*$/gm, '')
      }
      var done = function () {
        btn.classList.add('copied')
        setTimeout(function () { btn.classList.remove('copied') }, 1400)
      }
      if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, function () {})
    })
  })
  document.querySelectorAll('.tab').forEach(function (tab) {
    tab.addEventListener('click', function () {
      document.querySelectorAll('.tab, .tab-panel').forEach(function (el) { el.classList.remove('active') })
      tab.classList.add('active')
      document.querySelector('.tab-panel[data-panel="' + tab.dataset.tab + '"]').classList.add('active')
    })
  })

  // Steps of a clip at a time: the last mark at or before it (marks from the recording, or spread evenly).
  function marks(clip, items, duration) {
    var known = STEPS[clip]
    return items.map(function (li, i) {
      var at = known && known[li.dataset.step]
      return typeof at === 'number' ? at : (duration || 0) * (i / items.length)
    })
  }
  function stepAt(times, t) {
    var current = 0
    for (var i = 0; i < times.length; i++) if (t + 0.05 >= times[i]) current = i
    return current
  }
  function highlight(list, video, clip) {
    var items = Array.prototype.slice.call(list.querySelectorAll('li'))
    var times = marks(clip, items, video.duration)
    var i = stepAt(times, video.currentTime)
    items.forEach(function (li, j) {
      li.classList.toggle('now', j === i)
      li.classList.toggle('done', j < i)
    })
    return items[i]
  }

  // Cards: hover plays the clip from its start and marks the step it is at. A touch screen has no hover: there a
  // clip plays while its picture is on screen, and a touch that ends a scroll opens nothing.
  var touch = window.matchMedia('(hover: none)').matches
  var scrolledAt = 0
  window.addEventListener('scroll', function () { scrolledAt = Date.now() }, { passive: true })
  var cards = Array.prototype.slice.call(document.querySelectorAll('.card'))
  var players = new Map()
  cards.forEach(function (card) {
    var video = card.querySelector('video')
    var steps = card.querySelector('.steps')
    var load = function () { if (!video.src) video.src = video.dataset.src }
    video.addEventListener('timeupdate', function () { highlight(steps, video, card.dataset.clip) })
    video.addEventListener('ended', function () { video.currentTime = 0; video.play().catch(function () {}) })
    var play = function () {
      load()
      video.currentTime = 0
      video.play().catch(function () {})
      card.classList.add('playing')
    }
    var stop = function () {
      video.pause()
      card.classList.remove('playing')
      steps.querySelectorAll('li').forEach(function (li) { li.classList.remove('now', 'done') })
    }
    players.set(card.querySelector('.thumb'), { play: play, stop: stop })
    if (!still && !touch) {
      card.addEventListener('mouseenter', play)
      card.addEventListener('mouseleave', stop)
    }
    card.addEventListener('click', function () {
      if (touch && Date.now() - scrolledAt < 300) return
      open(cards.indexOf(card))
    })
    card.tabIndex = 0
    card.setAttribute('role', 'button')
    card.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(cards.indexOf(card)) }
    })
  })
  // Posters: a card's picture loads when the card comes within a screen of view (data-poster), so the demo, near the
  // top, has the network first.
  var poster = function (video) { if (!video.getAttribute('poster')) video.poster = video.dataset.poster }
  if ('IntersectionObserver' in window) {
    var near = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return
        poster(e.target.querySelector('video'))
        near.unobserve(e.target)
      })
    }, { rootMargin: '100% 0px' })
    players.forEach(function (_, thumb) { near.observe(thumb) })
  } else cards.forEach(function (card) { poster(card.querySelector('video')) })
  if (touch && !still && 'IntersectionObserver' in window) {
    var onScreen = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        var player = players.get(e.target)
        if (e.isIntersecting) player.play()
        else player.stop()
      })
    }, { threshold: 0.75 })
    players.forEach(function (_, thumb) { onScreen.observe(thumb) })
  }

  // Six recordings first: the button under the list shows the nine marked data-more and hides them again. Without the
  // script all fifteen stay on the page and the button stays hidden. A card being hidden stops, and focus inside it
  // moves to the button.
  var moreButton = document.getElementById('more-clips')
  var moreCards = cards.filter(function (card) { return card.hasAttribute('data-more') })
  function showMore(open) {
    if (!moreButton) return
    if (!open && moreCards.some(function (card) { return card.contains(document.activeElement) })) moreButton.focus()
    moreCards.forEach(function (card) {
      if (!open) players.get(card.querySelector('.thumb')).stop()
      card.hidden = !open
    })
    moreButton.setAttribute('aria-expanded', String(open))
  }
  if (moreButton && moreCards.length) {
    moreButton.hidden = false
    showMore(false)
    moreButton.addEventListener('click', function () { showMore(moreButton.getAttribute('aria-expanded') !== 'true') })
    // Hidden cards never come near, so their pictures load when the first six do, after those, and are there on the press.
    if ('IntersectionObserver' in window) {
      var ahead = new IntersectionObserver(function (entries) {
        if (!entries.some(function (e) { return e.isIntersecting })) return
        ahead.disconnect()
        moreCards.forEach(function (card) {
          var picture = new Image()
          picture.fetchPriority = 'low'
          picture.onload = function () { poster(card.querySelector('video')) }
          picture.src = card.querySelector('video').dataset.poster
        })
      }, { rootMargin: '100% 0px' })
      ahead.observe(document.getElementById('clips'))
    }
  }

  // The large view: the clip grows out of its card to the middle of the screen, and back into it on close.
  var lb = document.getElementById('lightbox')
  var frame = lb.querySelector('.lb-video')
  var lbVideo = frame.querySelector('video')
  var caption = lb.querySelector('.lb-caption')
  var lbSteps = lb.querySelector('.lb-steps')
  var side = lb.querySelector('.lb-side')
  var backdrop = lb.querySelector('.lb-backdrop')
  var currentIndex = -1
  var opener = null
  var EASE = 'cubic-bezier(.2,.8,.2,1)'

  function morph(fromRect, toRect, reverse) {
    var dx = fromRect.left - toRect.left
    var dy = fromRect.top - toRect.top
    var sx = fromRect.width / toRect.width
    var sy = fromRect.height / toRect.height
    var small = 'translate(' + dx + 'px,' + dy + 'px) scale(' + sx + ',' + sy + ')'
    var frames = [{ transform: small, borderRadius: '14px' }, { transform: 'none', borderRadius: '16px' }]
    if (reverse) frames.reverse()
    return frame.animate(frames, { duration: still ? 0 : 480, easing: EASE, fill: 'both' })
  }
  function fill(index) {
    var card = cards[index]
    var clip = card.dataset.clip
    lb.dataset.clip = clip
    lb.querySelector('#lb-title').innerHTML = card.querySelector('h3').innerHTML
    lb.querySelector('.lb-text').innerHTML = card.querySelector('.card-body > p[lang="en"]').outerHTML + card.querySelector('.card-body > p[lang="ko"]').outerHTML
    lbSteps.innerHTML = card.querySelector('.steps').innerHTML
    lbSteps.querySelectorAll('li').forEach(function (li) { li.classList.remove('now', 'done') })
    lbVideo.poster = card.querySelector('video').dataset.poster
    lbVideo.src = card.querySelector('video').dataset.src
    lbVideo.currentTime = 0
    lbVideo.play().catch(function () {})
  }
  function open(index) {
    var card = cards[index]
    card.querySelector('video').pause()
    opener = card
    currentIndex = index
    var from = card.querySelector('.thumb').getBoundingClientRect()
    lb.hidden = false
    document.body.classList.add('lb-open')
    fill(index)
    var to = frame.getBoundingClientRect()
    morph(from, to, false)
    backdrop.animate([{ opacity: 0 }, { opacity: 1 }], { duration: still ? 0 : 360, fill: 'both' })
    side.animate([{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'none' }],
      { duration: still ? 0 : 420, delay: still ? 0 : 160, easing: EASE, fill: 'both' })
    lb.querySelector('.lb-close').focus({ preventScroll: true })
  }
  function close() {
    if (lb.hidden) return
    lbVideo.pause()
    var card = cards[currentIndex]
    var to = frame.getBoundingClientRect()
    var target = card.querySelector('.thumb').getBoundingClientRect()
    var anim = morph(target, to, true)
    backdrop.animate([{ opacity: 1 }, { opacity: 0 }], { duration: still ? 0 : 300, fill: 'both' })
    side.animate([{ opacity: 1 }, { opacity: 0 }], { duration: still ? 0 : 160, fill: 'both' })
    anim.onfinish = function () {
      lb.hidden = true
      document.body.classList.remove('lb-open')
      frame.getAnimations().forEach(function (a) { a.cancel() })
      lbVideo.removeAttribute('src')
      lbVideo.load()
      if (opener) opener.focus({ preventScroll: true })
    }
  }
  function go(step) {
    currentIndex = (currentIndex + step + cards.length) % cards.length
    // previous and next go through all fifteen; landing on a hidden one opens the list, so the close and the focus
    // that follows go back to a card on the page
    if (cards[currentIndex].hidden) showMore(true)
    opener = cards[currentIndex]
    frame.animate([{ opacity: 0.2 }, { opacity: 1 }], { duration: still ? 0 : 260 })
    fill(currentIndex)
  }
  lbVideo.addEventListener('timeupdate', function () {
    var li = highlight(lbSteps, lbVideo, lb.dataset.clip)
    var text = li ? li.querySelector('[lang="' + root.lang + '"]').textContent : ''
    if (caption.dataset.text !== text) {
      caption.dataset.text = text
      caption.textContent = text
      caption.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: still ? 0 : 280, easing: EASE })
    }
  })
  lbVideo.addEventListener('ended', function () { lbVideo.currentTime = 0; lbVideo.play().catch(function () {}) })
  lb.querySelectorAll('[data-close]').forEach(function (el) { el.addEventListener('click', close) })
  lb.querySelector('[data-prev]').addEventListener('click', function () { go(-1) })
  lb.querySelector('[data-next]').addEventListener('click', function () { go(1) })
  document.addEventListener('keydown', function (e) {
    if (lb.hidden) return
    if (e.key === 'Escape') close()
    else if (e.key === 'ArrowRight') go(1)
    else if (e.key === 'ArrowLeft') go(-1)
  })

  // Questions: an answer slides open and shut (a <details> alone shows and hides it at once). While closing, the
  // details stays open until the answer has folded, with .closing for the look of a closed one.
  document.querySelectorAll('.faq details').forEach(function (item) {
    var answer = item.querySelector('.answer')
    var running = null
    item.querySelector('summary').addEventListener('click', function (e) {
      if (still) return
      e.preventDefault()
      // a closed answer still reports its height, so it starts from nothing; one mid-slide starts where it is
      var from = item.open ? answer.getBoundingClientRect().height : 0
      if (running) running.cancel()
      var opening = !item.open || item.classList.contains('closing')
      item.classList.toggle('closing', !opening)
      item.open = true
      var pad = getComputedStyle(answer).paddingBottom
      var to = opening ? answer.scrollHeight : 0
      running = answer.animate(
        [
          { height: from + 'px', paddingBottom: from ? pad : '0px', opacity: opening ? Math.min(1, from / to) : 1 },
          { height: to + 'px', paddingBottom: opening ? pad : '0px', opacity: opening ? 1 : 0 },
        ],
        { duration: opening ? 360 : 280, easing: EASE },
      )
      running.onfinish = function () {
        running = null
        if (!opening) {
          item.open = false
          item.classList.remove('closing')
        }
      }
    })
  })
})()
