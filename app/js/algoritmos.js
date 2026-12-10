/*
 * algoritmos.js — Núcleo de análisis espacial (v2, ámbito Madrid).
 *
 * Grafo viario contraído: nodos = intersecciones (ids secuenciales, coordenadas
 * en array plano [lat0, lon0, lat1, lon1, ...]); aristas = [a, b, longitud_m,
 * clase, geometria_plana]. Las longitudes conservan la distancia real por la
 * calle aunque los nodos intermedios de grado 2 se hayan eliminado.
 *
 * Los puntos (secciones, cargadores, candidatos) se proyectan sobre la arista
 * más próxima (distancia a segmento), no solo sobre nodos: la distancia por red
 * incluye el tramo a lo largo de la arista hasta su extremo más favorable más
 * el enlace perpendicular punto–calle.
 *
 * Módulo UMD: funciona en el navegador (window.Algoritmos) y en Node (tests).
 */
(function (global) {
  "use strict";

  var R_TIERRA = 6371000;

  function haversineM(a, b) {
    var la1 = (a[0] * Math.PI) / 180, lo1 = (a[1] * Math.PI) / 180;
    var la2 = (b[0] * Math.PI) / 180, lo2 = (b[1] * Math.PI) / 180;
    var h = Math.sin((la2 - la1) / 2) ** 2 +
      Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2;
    return 2 * R_TIERRA * Math.asin(Math.sqrt(h));
  }

  /* Construye la lista de adyacencia a partir de red = {nodos: plano, aristas: [...]}. */
  function construirGrafo(red) {
    var n = red.nodos.length / 2;
    var ady = new Array(n);
    for (var i = 0; i < n; i++) ady[i] = [];
    red.aristas.forEach(function (e, idx) {
      var a = e[0], b = e[1], d = e[2];
      if (a === b || !(d > 0)) return;
      ady[a].push([b, d, idx]);
      ady[b].push([a, d, idx]);
    });
    return { n: n, ady: ady, nodos: red.nodos, aristas: red.aristas };
  }

  function coordNodo(grafo, i) {
    return [grafo.nodos[2 * i], grafo.nodos[2 * i + 1]];
  }

  /*
   * Índice espacial en rejilla sobre los segmentos de las geometrías.
   * Cada segmento guarda su distancia acumulada desde el extremo A de la
   * arista, reescalada para que el total coincida con la longitud viaria.
   */
  function crearIndiceAristas(grafo, celdaDeg) {
    celdaDeg = celdaDeg || 0.004;
    var celdas = new Map();
    var segmentos = [];
    grafo.aristas.forEach(function (e, idx) {
      var geom = e[4];
      var pts = [];
      for (var i = 0; i < geom.length; i += 2) pts.push([geom[i], geom[i + 1]]);
      if (pts.length < 2) pts = [coordNodo(grafo, e[0]), coordNodo(grafo, e[1])];
      var cum = [0];
      for (var j = 1; j < pts.length; j++) cum.push(cum[j - 1] + haversineM(pts[j - 1], pts[j]));
      var totalGeom = cum[cum.length - 1] || 1;
      var escala = e[2] / totalGeom;
      for (var k = 0; k < pts.length - 1; k++) {
        var seg = {
          arista: idx, p1: pts[k], p2: pts[k + 1],
          desdeA: cum[k] * escala, segLen: (cum[k + 1] - cum[k]) * escala
        };
        var sid = segmentos.length;
        segmentos.push(seg);
        var cx1 = Math.floor(Math.min(pts[k][1], pts[k + 1][1]) / celdaDeg);
        var cx2 = Math.floor(Math.max(pts[k][1], pts[k + 1][1]) / celdaDeg);
        var cy1 = Math.floor(Math.min(pts[k][0], pts[k + 1][0]) / celdaDeg);
        var cy2 = Math.floor(Math.max(pts[k][0], pts[k + 1][0]) / celdaDeg);
        for (var cx = cx1; cx <= cx2; cx++) {
          for (var cy = cy1; cy <= cy2; cy++) {
            var clave = cx + "," + cy;
            var arr = celdas.get(clave);
            if (!arr) { arr = []; celdas.set(clave, arr); }
            arr.push(sid);
          }
        }
      }
    });
    return { celdas: celdas, segmentos: segmentos, celdaDeg: celdaDeg, grafo: grafo };
  }

  /* Distancia punto-segmento en metros (aproximación equirrectangular local). */
  function distPuntoSegmento(lat, lon, p1, p2) {
    var kx = 111320 * Math.cos((lat * Math.PI) / 180);
    var ky = 110540;
    var x = lon * kx, y = lat * ky;
    var x1 = p1[1] * kx, y1 = p1[0] * ky;
    var x2 = p2[1] * kx, y2 = p2[0] * ky;
    var dx = x2 - x1, dy = y2 - y1;
    var len2 = dx * dx + dy * dy;
    var t = len2 === 0 ? 0 : ((x - x1) * dx + (y - y1) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    var px = x1 + t * dx, py = y1 + t * dy;
    return { d: Math.hypot(x - px, y - py), t: t };
  }

  /*
   * Proyecta un punto sobre la arista más próxima.
   * Si se aporta el campo de distancias `dist`, exige que la arista pertenezca
   * a la componente alcanzable (evita callejones OSM desconectados del resto
   * de la red) y elige la arista accesible más próxima.
   * Devuelve {arista, a, b, longitud, desdeA, enlace} o null si no hay red cerca.
   */
  function proyectar(indice, lat, lon, dist) {
    var celda = indice.celdaDeg;
    var cx0 = Math.floor(lon / celda), cy0 = Math.floor(lat / celda);
    var mejor = null;
    for (var radio = 0; radio <= 40; radio++) {
      for (var cx = cx0 - radio; cx <= cx0 + radio; cx++) {
        for (var cy = cy0 - radio; cy <= cy0 + radio; cy++) {
          if (radio > 0 && Math.abs(cx - cx0) !== radio && Math.abs(cy - cy0) !== radio) continue;
          var arr = indice.celdas.get(cx + "," + cy);
          if (!arr) continue;
          for (var s = 0; s < arr.length; s++) {
            var seg = indice.segmentos[arr[s]];
            var r = distPuntoSegmento(lat, lon, seg.p1, seg.p2);
            if (mejor && r.d >= mejor.enlace) continue;
            var e = indice.grafo.aristas[seg.arista];
            if (dist && !isFinite(dist[e[0]]) && !isFinite(dist[e[1]])) continue;
            mejor = {
              arista: seg.arista, a: e[0], b: e[1], longitud: e[2],
              desdeA: seg.desdeA + r.t * seg.segLen, enlace: r.d
            };
          }
        }
      }
      // Si ya hay candidato y el anillo siguiente está más lejos que él, parar.
      if (mejor && radio * celda * 85000 > mejor.enlace + 400) break;
    }
    return mejor;
  }

  /* Dijkstra multiflujo con montículo binario. Fuentes = proyecciones de cargadores. */
  function dijkstra(grafo, fuentes) {
    var dist = new Float64Array(grafo.n).fill(Infinity);
    var heapD = [], heapN = [];
    function push(d, n) {
      heapD.push(d); heapN.push(n);
      var i = heapD.length - 1;
      while (i > 0) {
        var p = (i - 1) >> 1;
        if (heapD[p] <= heapD[i]) break;
        var td = heapD[p]; heapD[p] = heapD[i]; heapD[i] = td;
        var tn = heapN[p]; heapN[p] = heapN[i]; heapN[i] = tn;
        i = p;
      }
    }
    function pop() {
      var topD = heapD[0], topN = heapN[0];
      var ld = heapD.pop(), ln = heapN.pop();
      if (heapD.length) {
        heapD[0] = ld; heapN[0] = ln;
        var i = 0;
        for (;;) {
          var l = 2 * i + 1, r = l + 1, m = i;
          if (l < heapD.length && heapD[l] < heapD[m]) m = l;
          if (r < heapD.length && heapD[r] < heapD[m]) m = r;
          if (m === i) break;
          var td = heapD[m]; heapD[m] = heapD[i]; heapD[i] = td;
          var tn = heapN[m]; heapN[m] = heapN[i]; heapN[i] = tn;
          i = m;
        }
      }
      return [topD, topN];
    }
    fuentes.forEach(function (f) {
      if (!f) return;
      var da = f.desdeA + f.enlace;
      var db = f.longitud - f.desdeA + f.enlace;
      if (da < dist[f.a]) { dist[f.a] = da; push(da, f.a); }
      if (db < dist[f.b]) { dist[f.b] = db; push(db, f.b); }
    });
    while (heapD.length) {
      var par = pop(), d = par[0], u = par[1];
      if (d > dist[u]) continue;
      var vecinos = grafo.ady[u];
      for (var i = 0; i < vecinos.length; i++) {
        var v = vecinos[i][0], nd = d + vecinos[i][1];
        if (nd < dist[v]) { dist[v] = nd; push(nd, v); }
      }
    }
    return dist;
  }

  /* Distancia por red hasta un punto proyectado, dado el campo de distancias. */
  function distanciaAPunto(dist, proy) {
    if (!proy) return Infinity;
    var viaA = dist[proy.a] + proy.desdeA;
    var viaB = dist[proy.b] + (proy.longitud - proy.desdeA);
    return Math.min(viaA, viaB) + proy.enlace;
  }

  /* Cobertura: población dentro/fuera del umbral según distancia del centroide. */
  function calcularCobertura(secciones, proyecciones, dist, umbralM) {
    var dentro = 0, fuera = 0, sinAcceso = 0, secDentro = 0, secFuera = 0;
    var porSeccion = new Map();
    secciones.forEach(function (s, i) {
      var d = distanciaAPunto(dist, proyecciones[i]);
      porSeccion.set(s.codigo, d);
      if (!isFinite(d)) { sinAcceso += s.poblacion; fuera += s.poblacion; secFuera++; }
      else if (d <= umbralM) { dentro += s.poblacion; secDentro++; }
      else { fuera += s.poblacion; secFuera++; }
    });
    var total = dentro + fuera;
    return {
      umbralM: umbralM, poblacionDentro: dentro, poblacionFuera: fuera,
      poblacionSinAcceso: sinAcceso, seccionesDentro: secDentro, seccionesFuera: secFuera,
      porcentajeDentro: total ? (100 * dentro) / total : 0, porSeccion: porSeccion
    };
  }

  /*
   * Evaluación multicriterio de un emplazamiento candidato.
   * C1 población que pasaría a estar cubierta (referencia absoluta 15 000 hab.),
   * C2 déficit actual del entorno (distancia al cargador más próximo / 1 500 m),
   * C3 sinergia (equipamientos + aparcamientos a ≤300 m por red, tope 15),
   * C4 conectividad (nodos alcanzables a ≤500 m, tope 800).
   */
  function evaluarCandidato(grafo, indice, secciones, proySecciones, distBase,
                            umbralM, pesos, lat, lon, proySinergia) {
    var proy = proyectar(indice, lat, lon, distBase);
    if (!proy) return null;
    var distC = dijkstra(grafo, [proy]);
    var ganada = 0;
    secciones.forEach(function (s, i) {
      var dBase = distanciaAPunto(distBase, proySecciones[i]);
      if (dBase > umbralM && distanciaAPunto(distC, proySecciones[i]) <= umbralM) ganada += s.poblacion;
    });
    var dCargador = distanciaAPunto(distBase, proy);
    var sinergia = 0;
    (proySinergia || []).forEach(function (p) {
      if (p && distanciaAPunto(distC, p) <= 300) sinergia++;
    });
    var alcanzables = 0;
    for (var i = 0; i < distC.length; i++) if (distC[i] <= 500) alcanzables++;
    var c1 = Math.min(ganada / 15000, 1);
    var c2 = Math.min(dCargador / 1500, 1);
    var c3 = Math.min(sinergia / 15, 1);
    var c4 = Math.min(alcanzables / 800, 1);
    var suma = pesos.c1 + pesos.c2 + pesos.c3 + pesos.c4 || 1;
    var puntuacion = (100 * (pesos.c1 * c1 + pesos.c2 * c2 + pesos.c3 * c3 + pesos.c4 * c4)) / suma;
    return {
      lat: lat, lon: lon, puntuacion: puntuacion,
      clase: puntuacion >= 70 ? "A" : puntuacion >= 50 ? "B" : "C",
      poblacionGanada: ganada, distanciaCargador: dCargador,
      sinergia: sinergia, nodosAlcanzables: alcanzables,
      criterios: { c1: c1, c2: c2, c3: c3, c4: c4 }
    };
  }

  var api = {
    haversineM: haversineM,
    construirGrafo: construirGrafo,
    coordNodo: coordNodo,
    crearIndiceAristas: crearIndiceAristas,
    proyectar: proyectar,
    dijkstra: dijkstra,
    distanciaAPunto: distanciaAPunto,
    calcularCobertura: calcularCobertura,
    evaluarCandidato: evaluarCandidato
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.Algoritmos = api;
})(typeof window !== "undefined" ? window : globalThis);
