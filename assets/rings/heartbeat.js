(() => {
  const stage = document.getElementById('rings-background');
  const poster = document.getElementById('rings-poster');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const pixelScale = Math.max(1, (window.devicePixelRatio || 1) / 1.8);
  let effect;
  try {
    effect = VANTA.RINGS({el: stage, THREE, backgroundColor: 0x20262d,
      minWidth: 1, minHeight: 1, scale: pixelScale, scaleMobile: pixelScale,
      mouseControls: true, touchControls: false, gyroControls: false});
  } catch { return; }
  if (!effect.rings?.length || !effect.renderer) return;

  // All arcs share the heartbeat, with individual timing and travel within each beat.
  cancelAnimationFrame(effect.req);
  const beatPeriod = 3.2;
  const outwardTravelTime = 1.1;
  function randomStream(index) {
    let state = Math.imul(index + 1, 2654435761) >>> 0;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
  }

  // Use the centerline of each extruded band, measured in the plane of the rings.
  const radii = effect.rings.map(mesh => {
    const edges = mesh.geometry.parameters.shapes.curves.filter(curve => curve.isEllipseCurve);
    return (edges[0].xRadius + edges[edges.length - 1].xRadius) / 2;
  });
  const innerRadius = Math.min(...radii);
  const radialSpan = Math.max(1, Math.max(...radii) - innerRadius);
  const rings = effect.rings.map((mesh, index) => {
    const random = randomStream(index);
    const radius = radii[index];
    // Let the pulse spend more time among the densely packed inner arcs.
    const onset = outwardTravelTime * Math.sqrt((radius - innerRadius) / radialSpan);
    const direction = random() * Math.PI * 2;
    return {
      mesh, origin: mesh.position.clone(), rotation: mesh.rotation.clone(),
      baseHeight: 4.8 + 8.4 * random(), onset,
      flight: .16 + .085 * random(),
      driftX: .23 * Math.cos(direction), driftZ: .23 * Math.sin(direction),
      tilt: (random() - .5) * Math.min(.23, 4 / Math.max(radius, 1))
    };
  });
  const lookAt = new THREE.Vector3(0, 25, 7);

  function jumpProfile(age, duration) {
    if (age <= 0 || age >= duration) return 0;
    // A quick lift reaches its peak one third of the way through, then eases home.
    const progress = age / duration;
    const ramp = progress < 1 / 3 ? 3 * progress : 1.5 * (1 - progress);
    return ramp * ramp * (3 - 2 * ramp);
  }
  let elapsed = 0;
  let lastFrame;
  let frame = 0;
  let visible = true;
  let contextLost = false;

  function render(delta) {
    const camera = effect.camera;
    const blend = 1 - Math.exp(-delta * 2.4);
    if (!motion.matches) {
      camera.position.x += ((camera.tx ?? 0) - camera.position.x) * blend;
      camera.position.y += ((camera.ty ?? 125) - camera.position.y) * blend;
    }
    camera.lookAt(lookAt);
    const phase = elapsed % beatPeriod;
    for (const arc of rings) {
      const age = phase - arc.onset;
      const lift = motion.matches ? 0 : arc.baseHeight * jumpProfile(age, arc.flight);
      arc.mesh.position.set(arc.origin.x + arc.driftX * lift, arc.origin.y + lift, arc.origin.z + arc.driftZ * lift);
      arc.mesh.rotation.x = arc.rotation.x + arc.tilt * lift / arc.baseHeight;
      arc.mesh.rotation.z = arc.rotation.z + elapsed * 60 * arc.mesh.speed;
    }
    effect.renderer.render(effect.scene, camera);
  }

  function tick(now) {
    if (contextLost || document.hidden || !visible || motion.matches) {
      sync();
      return;
    }
    const delta = lastFrame === undefined ? 0 : (now - lastFrame)/1000;
    lastFrame = now;
    elapsed += delta;
    render(delta);
    frame = requestAnimationFrame(tick);
  }
  function sync() {
    cancelAnimationFrame(frame);
    lastFrame = undefined;
    if (contextLost || document.hidden || !visible) return;
    if (motion.matches) render(0);
    else frame = requestAnimationFrame(tick);
  }
  function resize() {
    if (contextLost) return;
    effect.resize();
    const aspect = effect.width / effect.height;
    const portrait = aspect < 1;
    effect.cont.scale.setScalar(portrait ? .60 : 1);
    effect.cont.position.x = portrait ? 12 * aspect : Math.min(42, 23 * aspect);
    render(0);
  }
  const canvas = effect.renderer.domElement;
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault(); contextLost = true; poster.hidden = false; sync();
  });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false; resize(); poster.hidden = true; sync();
  });
  new ResizeObserver(resize).observe(stage);
  new IntersectionObserver(([entry]) => {visible = entry.isIntersecting; sync();}).observe(stage);
  motion.addEventListener('change', sync);
  document.addEventListener('visibilitychange', sync);
  resize();
  poster.hidden = true;
  sync();
})();
