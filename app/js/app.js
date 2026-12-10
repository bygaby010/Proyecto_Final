/*
 * app.js — Interfaz del Visor de recarga eléctrica de Madrid (v2).
 * Ámbito: municipio completo (21 distritos, 2 462 secciones censales).
 * Carga los datos (JSON, incrustados o comprimidos con gzip en la versión de
 * un solo fichero), calcula la cobertura por red viaria sobre el grafo
 * contraído y gestiona la evaluación y comparación de candidatos.
 */
(function () {
  "use strict";
  var A = window.Algoritmos;
  var datos = null, grafo = null, indice = null, distRed = null, cobertura = null;
  var proySecciones = null, proySinergia = null;
  var candidatos = []; // {id, nombre, lat, lon, evaluacion, seleccionado}
  var siguienteId = 1;
  var modoClic = false;
  var capas = {};

  var mapa = L.map("mapa", { renderer: L.canvas(), preferCanvas: true }).setView([40.43, -3.70], 11);
  L.tileLayer("https://tms-ign-base.idee.es/1.0.0/IGNBaseGris/{z}/{x}/{-y}.jpeg", {
    maxZoom: 19,
    maxNativeZoom: 17,
    attribution: "© Instituto Geográfico Nacional (CC BY 4.0)"
  }).addTo(mapa);
  L.control.scale().addTo(mapa);

  function el(id) { return document.getElementById(id); }
  function fmt(n) { return Math.round(n).toLocaleString("es-ES"); }
  function umbral() { return parseInt(el("umbral").value, 10); }
  function pesos() {
    return {
      c1: parseInt(el("peso-c1").value, 10), c2: parseInt(el("peso-c2").value, 10),
      c3: parseInt(el("peso-c3").value, 10), c4: parseInt(el("peso-c4").value, 10)
    };
  }
  function estado(msg) { el("estadisticas").textContent = msg; }

  function colorSeccion(d, u) {
    if (!isFinite(d)) return "#7f1d1d";
    if (d <= u) return "#2e9e5b";
    if (d <= 1000) return "#e6c34a";
    if (d <= 1500) return "#e07b39";
    return "#c0392b";
  }

  function pintarDistritos() {
    capas.distritos = L.layerGroup();
    datos.distritos.forEach(function (d) {
      L.polygon(d.poligono, { color: "#1a3a5c", weight: 1.4, fill: false })
        .bindTooltip(d.nombre, { sticky: true }).addTo(capas.distritos);
    });
    capas.distritos.addTo(mapa);
  }

  function pintarSecciones() {
    if (capas.secciones) mapa.removeLayer(capas.secciones);
    capas.secciones = L.layerGroup();
    var u = umbral();
    datos.secciones.forEach(function (s, i) {
      var d = A.distanciaAPunto(distRed, proySecciones[i]);
      L.polygon(s.poligono, { color: "#666", weight: 0.3, fillColor: colorSeccion(d, u), fillOpacity: 0.55 })
        .bindPopup("<strong>Sección " + s.codigo + "</strong><br>" + s.distrito + " · " + s.barrio +
          "<br>Población (padrón): " + fmt(s.poblacion) +
          "<br>Distancia por red al cargador más próximo: " + (isFinite(d) ? fmt(d) + " m" : "sin acceso por red"))
        .addTo(capas.secciones);
    });
    if (el("capa-secciones").checked) capas.secciones.addTo(mapa);
  }

  function pintarCargadores() {
    capas.cargadores = L.layerGroup();
    datos.cargadores.forEach(function (c) {
      var oficial = c.fuente.indexOf("Ayuntamiento") === 0;
      L.circleMarker([c.lat, c.lon], {
        radius: oficial ? 6 : 4, color: "#ffffff", weight: 1,
        fillColor: oficial ? "#14532d" : "#2563eb", fillOpacity: 0.95
      }).bindPopup("<strong>" + (c.nombre || "Punto de recarga") + "</strong>" +
        (c.distrito ? "<br>" + c.distrito + (c.barrio ? " · " + c.barrio : "") : "") +
        (c.operador ? "<br>Operador: " + c.operador : "") +
        "<br>Fuente: " + c.fuente).addTo(capas.cargadores);
    });
    capas.cargadores.addTo(mapa);
  }

  function pintarVias() {
    var principales = { motorway: 1, trunk: 1, primary: 1, secondary: 1, tertiary: 1 };
    var lineas = [];
    datos.red.aristas.forEach(function (e) {
      if (!principales[e[3]]) return;
      var pts = [];
      for (var i = 0; i < e[4].length; i += 2) pts.push([e[4][i], e[4][i + 1]]);
      lineas.push(pts);
    });
    capas.vias = L.polyline(lineas, { color: "#94a3b8", weight: 0.7, opacity: 0.7 });
  }

  function pintarPuntos(clave, lista, color, texto) {
    capas[clave] = L.layerGroup();
    lista.forEach(function (p) {
      L.circleMarker([p.lat, p.lon], { radius: 2.5, color: color, weight: 0.6, fillOpacity: 0.7 })
        .bindPopup(texto(p)).addTo(capas[clave]);
    });
  }

  function pintarProcedencia() {
    var m = datos.meta;
    var html = "<p><strong>Ámbito:</strong> " + m.ambito + "</p>" +
      "<p><strong>Instantánea generada:</strong> " + new Date(m.generado).toLocaleString("es-ES") + "</p><ul>";
    m.fuentes.forEach(function (f) {
      html += "<li><a href=\"" + f.url + "\" target=\"_blank\" rel=\"noopener\">" + f.nombre + "</a><br><small>" + f.version + "</small></li>";
    });
    html += "</ul><p><strong>Conteos:</strong> " + fmt(m.conteos.secciones) + " secciones · " +
      fmt(m.conteos.poblacion_padron) + " hab. · " + m.conteos.cargadores_total + " cargadores (" +
      m.conteos.cargadores_oficiales + " oficiales) · grafo contraído de " + fmt(m.conteos.nodos_grafo) +
      " nodos y " + fmt(m.conteos.aristas_grafo) + " aristas (de " + fmt(m.conteos.nodos_grafo_brutos) + " nodos OSM).</p>";
    el("procedencia").innerHTML = html;
  }

  function pintarEstadisticas() {
    cobertura = A.calcularCobertura(datos.secciones, proySecciones, distRed, umbral());
    var c = cobertura;
    el("estadisticas").innerHTML =
      "<p><strong>Población dentro del umbral:</strong> " + fmt(c.poblacionDentro) + " hab. (" +
      c.porcentajeDentro.toLocaleString("es-ES", { maximumFractionDigits: 1 }) + " %)</p>" +
      "<p><strong>Población fuera:</strong> " + fmt(c.poblacionFuera) + " hab. · Secciones fuera: " +
      fmt(c.seccionesFuera) + " de " + fmt(datos.secciones.length) + "</p>" +
      (c.poblacionSinAcceso ? "<p><strong>Sin acceso por red:</strong> " + fmt(c.poblacionSinAcceso) + " hab.</p>" : "");
    // Cobertura por distrito al umbral actual
    var porDist = {};
    datos.secciones.forEach(function (s, i) {
      var d = A.distanciaAPunto(distRed, proySecciones[i]);
      porDist[s.distrito] = porDist[s.distrito] || { pob: 0, dentro: 0 };
      porDist[s.distrito].pob += s.poblacion;
      if (d <= umbral()) porDist[s.distrito].dentro += s.poblacion;
    });
    var filas = Object.keys(porDist).map(function (k) {
      return { distrito: k, pct: 100 * porDist[k].dentro / porDist[k].pob, dentro: porDist[k].dentro, pob: porDist[k].pob };
    }).sort(function (a, b) { return a.pct - b.pct; });
    var html = "<table><thead><tr><th>Distrito</th><th>Dentro del umbral</th><th>%</th></tr></thead><tbody>";
    filas.forEach(function (f) {
      html += "<tr><td>" + f.distrito + "</td><td>" + fmt(f.dentro) + " / " + fmt(f.pob) + "</td><td>" +
        f.pct.toLocaleString("es-ES", { maximumFractionDigits: 1 }) + "</td></tr>";
    });
    html += "</tbody></table>";
    el("tabla-distritos").innerHTML = html;
  }

  function recalcular() {
    el("umbral-valor").textContent = umbral();
    pintarEstadisticas();
    pintarSecciones();
    reevaluarCandidatos();
  }

  function asegurarSinergia(cb) {
    if (proySinergia) { cb(); return; }
    estado("Preparando equipamientos y aparcamientos…");
    setTimeout(function () {
      proySinergia = datos.equipamientos.concat(datos.aparcamientos).map(function (p) {
        return A.proyectar(indice, p.lat, p.lon, distRed);
      });
      pintarEstadisticas();
      cb();
    }, 30);
  }

  function evaluar(lat, lon) {
    return A.evaluarCandidato(grafo, indice, datos.secciones, proySecciones, distRed,
      umbral(), pesos(), lat, lon, proySinergia);
  }

  function anadirCandidato(lat, lon, nombre) {
    var ev = evaluar(lat, lon);
    if (!ev) return null;
    var c = { id: siguienteId++, nombre: nombre || ("Candidato " + siguienteId), lat: lat, lon: lon, evaluacion: ev, seleccionado: false };
    candidatos.push(c);
    return c;
  }

  function pintarMarcadoresCandidatos() {
    if (capas.candidatos) mapa.removeLayer(capas.candidatos);
    capas.candidatos = L.layerGroup();
    candidatos.forEach(function (c) {
      var color = c.evaluacion.clase === "A" ? "#2e9e5b" : c.evaluacion.clase === "B" ? "#e6c34a" : "#c0392b";
      L.circleMarker([c.lat, c.lon], { radius: 9, color: "#111", weight: 1.5, fillColor: color, fillOpacity: 0.9 })
        .bindPopup("<strong>" + c.nombre + "</strong><br>Puntuación: " + c.evaluacion.puntuacion.toFixed(1) +
          " (clase " + c.evaluacion.clase + ")<br>Población ganada: " + fmt(c.evaluacion.poblacionGanada) + " hab.")
        .addTo(capas.candidatos);
    });
    capas.candidatos.addTo(mapa);
  }

  function pintarTablaCandidatos() {
    var cont = el("tabla-candidatos");
    if (!candidatos.length) {
      cont.innerHTML = "<p class=\"nota\">Todavía no hay candidatos. Use «Proponer candidatos automáticos» o añada uno con clic en el mapa.</p>";
      pintarComparacion();
      return;
    }
    var html = "<table><thead><tr><th>Comparar</th><th>Candidato</th><th>Puntuación</th><th>Clase</th>" +
      "<th>Población ganada</th><th>Dist. al cargador</th><th>Sinergia</th><th>Nodos ≤500 m</th></tr></thead><tbody>";
    candidatos.slice().sort(function (a, b) { return b.evaluacion.puntuacion - a.evaluacion.puntuacion; }).forEach(function (c) {
      var e = c.evaluacion;
      html += "<tr><td><input type=\"checkbox\" data-id=\"" + c.id + "\" class=\"sel-comp\"" + (c.seleccionado ? " checked" : "") + "></td>" +
        "<td>" + c.nombre + "</td><td>" + e.puntuacion.toFixed(1) + "</td><td>" + e.clase + "</td>" +
        "<td>" + fmt(e.poblacionGanada) + " hab.</td><td>" + fmt(e.distanciaCargador) + " m</td>" +
        "<td>" + e.sinergia + "</td><td>" + fmt(e.nodosAlcanzables) + "</td></tr>";
    });
    html += "</tbody></table>";
    cont.innerHTML = html;
    cont.querySelectorAll(".sel-comp").forEach(function (chk) {
      chk.addEventListener("change", function () {
        var c = candidatos.find(function (x) { return x.id === parseInt(chk.dataset.id, 10); });
        var marcados = candidatos.filter(function (x) { return x.seleccionado; }).length;
        if (chk.checked && marcados >= 3) { chk.checked = false; return; }
        c.seleccionado = chk.checked;
        pintarComparacion();
      });
    });
    pintarComparacion();
  }

  function pintarComparacion() {
    var sel = candidatos.filter(function (c) { return c.seleccionado; });
    var cont = el("tabla-comparacion");
    if (sel.length < 2) {
      cont.innerHTML = "<p class=\"nota\">Seleccione entre 2 y 3 candidatos en la tabla anterior.</p>";
      return;
    }
    var filas = [
      ["Puntuación (0–100)", function (e) { return e.puntuacion.toFixed(1); }],
      ["Clase", function (e) { return e.clase; }],
      ["Población ganada (hab.)", function (e) { return fmt(e.poblacionGanada); }],
      ["Distancia al cargador más próximo (m)", function (e) { return fmt(e.distanciaCargador); }],
      ["C1 Población ganada", function (e) { return e.criterios.c1.toFixed(3); }],
      ["C2 Déficit de acceso", function (e) { return e.criterios.c2.toFixed(3); }],
      ["C3 Sinergia urbana", function (e) { return e.criterios.c3.toFixed(3); }],
      ["C4 Conectividad viaria", function (e) { return e.criterios.c4.toFixed(3); }],
      ["Equipamientos/aparcamientos ≤300 m", function (e) { return e.sinergia; }],
      ["Nodos alcanzables ≤500 m", function (e) { return fmt(e.nodosAlcanzables); }],
      ["Coordenadas", function (e, c) { return c.lat.toFixed(5) + ", " + c.lon.toFixed(5); }]
    ];
    var html = "<table><thead><tr><th>Criterio</th>" + sel.map(function (c) { return "<th>" + c.nombre + "</th>"; }).join("") + "</tr></thead><tbody>";
    filas.forEach(function (f) {
      html += "<tr><td>" + f[0] + "</td>" + sel.map(function (c) { return "<td>" + f[1](c.evaluacion, c) + "</td>"; }).join("") + "</tr>";
    });
    html += "</tbody></table>";
    cont.innerHTML = html;
  }

  function reevaluarCandidatos() {
    if (!candidatos.length || !proySinergia) return;
    candidatos.forEach(function (c) { c.evaluacion = evaluar(c.lat, c.lon); });
    pintarMarcadoresCandidatos();
    pintarTablaCandidatos();
  }

  function hashParametros(obj) {
    var s = JSON.stringify(obj);
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(16);
  }

  function datosInforme() {
    var params = {
      umbral_m: umbral(), pesos: pesos(),
      instantanea: datos.meta.generado, fuentes: datos.meta.fuentes,
      conteos: datos.meta.conteos
    };
    return {
      titulo: "Informe de apoyo a la ubicación de estaciones de recarga — Madrid",
      generado: new Date().toISOString(),
      parametros: params,
      hash_parametros: hashParametros(params),
      cobertura: {
        poblacion_dentro: cobertura.poblacionDentro,
        poblacion_fuera: cobertura.poblacionFuera,
        porcentaje_dentro: +cobertura.porcentajeDentro.toFixed(2),
        secciones_fuera: cobertura.seccionesFuera
      },
      candidatos: candidatos.map(function (c) {
        return {
          nombre: c.nombre, lat: c.lat, lon: c.lon,
          puntuacion: +c.evaluacion.puntuacion.toFixed(2), clase: c.evaluacion.clase,
          poblacion_ganada: c.evaluacion.poblacionGanada,
          distancia_cargador_m: Math.round(c.evaluacion.distanciaCargador),
          criterios: c.evaluacion.criterios
        };
      }),
      nota: "La puntuación apoya la comparación entre emplazamientos; no sustituye el estudio de capacidad de red eléctrica, disponibilidad de suelo ni permisos. No se afirma ninguna reducción de emisiones sin evidencia."
    };
  }

  function descargar(nombre, contenido, tipo) {
    var a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([contenido], { type: tipo }));
    a.download = nombre;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function generarInformeHTML() {
    var inf = datosInforme();
    var filas = inf.candidatos.map(function (c) {
      return "<tr><td>" + c.nombre + "</td><td>" + c.puntuacion + "</td><td>" + c.clase + "</td><td>" +
        fmt(c.poblacion_ganada) + "</td><td>" + fmt(c.distancia_cargador_m) + " m</td></tr>";
    }).join("");
    var html = "<!DOCTYPE html><html lang=\"es\"><head><meta charset=\"utf-8\"><title>" + inf.titulo + "</title>" +
      "<style>body{font-family:Georgia,serif;max-width:800px;margin:40px auto;color:#222}table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:6px;text-align:left}</style></head><body>" +
      "<h1>" + inf.titulo + "</h1><p>Generado: " + inf.generado + " · Hash de parámetros: " + inf.hash_parametros + "</p>" +
      "<h2>Cobertura (umbral " + inf.parametros.umbral_m + " m por red viaria)</h2>" +
      "<p>Población dentro: " + fmt(inf.cobertura.poblacion_dentro) + " hab. (" + inf.cobertura.porcentaje_dentro + " %). " +
      "Fuera: " + fmt(inf.cobertura.poblacion_fuera) + " hab. Secciones fuera: " + inf.cobertura.secciones_fuera + ".</p>" +
      "<h2>Candidatos evaluados</h2><table><thead><tr><th>Nombre</th><th>Puntuación</th><th>Clase</th><th>Población ganada</th><th>Distancia al cargador</th></tr></thead><tbody>" + filas + "</tbody></table>" +
      "<h2>Parámetros y procedencia</h2><pre>" + JSON.stringify(inf.parametros, null, 2) + "</pre>" +
      "<p>" + inf.nota + "</p></body></html>";
    descargar("informe-recarga-madrid.html", html, "text/html");
  }

  function iniciar(d) {
    datos = d;
    estado("Construyendo la red viaria de Madrid…");
    setTimeout(function () {
      grafo = A.construirGrafo(datos.red);
      indice = A.crearIndiceAristas(grafo);
      var proyCargadores = datos.cargadores.map(function (c) { return A.proyectar(indice, c.lat, c.lon); });
      distRed = A.dijkstra(grafo, proyCargadores);
      proySecciones = datos.secciones.map(function (s) { return A.proyectar(indice, s.centroide[0], s.centroide[1], distRed); });
      pintarDistritos();
      pintarCargadores();
      pintarVias();
      pintarPuntos("aparcamientos", datos.aparcamientos, "#7c3aed", function (p) {
        return "<strong>" + p.nombre + "</strong>" + (p.capacidad ? "<br>Plazas: " + p.capacidad : "");
      });
      pintarPuntos("equipamientos", datos.equipamientos, "#b45309", function (p) {
        return "<strong>" + p.nombre + "</strong><br>Tipo: " + p.tipo;
      });
      pintarProcedencia();
      recalcular();
    }, 30);
  }

  function cargarDatos() {
    if (window.DATOS_GZIP_B64) {
      estado("Descomprimiendo los datos de Madrid…");
      var bin = atob(window.DATOS_GZIP_B64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
      new Response(stream).json().then(iniciar).catch(function (e) {
        estado("Error al descomprimir los datos: " + e.message);
      });
    } else if (window.DATOS_EMBEBIDOS) {
      iniciar(window.DATOS_EMBEBIDOS);
    } else {
      fetch("data/datos.json").then(function (r) { return r.json(); }).then(iniciar)
        .catch(function (e) { estado("Error al cargar data/datos.json: " + e.message); });
    }
  }

  // Controles
  el("umbral").addEventListener("input", recalcular);
  ["c1", "c2", "c3", "c4"].forEach(function (k) {
    el("peso-" + k).addEventListener("input", function () {
      el("peso-" + k + "-v").textContent = el("peso-" + k).value;
      reevaluarCandidatos();
    });
  });
  el("capa-secciones").addEventListener("change", function (e) {
    if (e.target.checked) capas.secciones.addTo(mapa); else mapa.removeLayer(capas.secciones);
  });
  el("capa-cargadores").addEventListener("change", function (e) {
    if (e.target.checked) capas.cargadores.addTo(mapa); else mapa.removeLayer(capas.cargadores);
  });
  el("capa-vias").addEventListener("change", function (e) {
    if (e.target.checked) capas.vias.addTo(mapa); else mapa.removeLayer(capas.vias);
  });
  el("capa-aparcamientos").addEventListener("change", function (e) {
    if (e.target.checked) capas.aparcamientos.addTo(mapa); else mapa.removeLayer(capas.aparcamientos);
  });
  el("capa-equipamientos").addEventListener("change", function (e) {
    if (e.target.checked) capas.equipamientos.addTo(mapa); else mapa.removeLayer(capas.equipamientos);
  });
  el("capa-distritos").addEventListener("change", function (e) {
    if (e.target.checked) capas.distritos.addTo(mapa); else mapa.removeLayer(capas.distritos);
  });

  el("btn-auto").addEventListener("click", function () {
    asegurarSinergia(function () {
      var candidatas = datos.secciones
        .map(function (s, i) { return { s: s, d: A.distanciaAPunto(distRed, proySecciones[i]) }; })
        .filter(function (x) { return x.d > umbral(); })
        .sort(function (a, b) { return b.s.poblacion - a.s.poblacion; })
        .slice(0, 20);
      var evaluados = [];
      var i = 0;
      estado("Evaluando candidatos automáticos (0/20)…");
      (function siguiente() {
        if (i >= candidatas.length) {
          evaluados.sort(function (a, b) { return b.evaluacion.puntuacion - a.evaluacion.puntuacion; });
          evaluados.slice(0, 5).forEach(function (c) { candidatos.push(c); });
          pintarEstadisticas();
          pintarMarcadoresCandidatos();
          pintarTablaCandidatos();
          return;
        }
        var s = candidatas[i].s;
        var ev = evaluar(s.centroide[0], s.centroide[1]);
        if (ev) evaluados.push({ id: siguienteId++, nombre: "Sección " + s.codigo + " · " + s.barrio + " (" + s.distrito + ")", lat: s.centroide[0], lon: s.centroide[1], evaluacion: ev, seleccionado: false });
        i++;
        estado("Evaluando candidatos automáticos (" + i + "/20)…");
        setTimeout(siguiente, 10);
      })();
    });
  });

  el("btn-clic").addEventListener("click", function () {
    modoClic = !modoClic;
    el("btn-clic").setAttribute("aria-pressed", String(modoClic));
    el("btn-clic").textContent = modoClic ? "Haga clic en el mapa… (pulse para cancelar)" : "Añadir candidato con clic en el mapa";
  });
  mapa.on("click", function (e) {
    if (!modoClic) return;
    asegurarSinergia(function () {
      var c = anadirCandidato(e.latlng.lat, e.latlng.lng, "Candidato manual " + siguienteId);
      if (c) { pintarMarcadoresCandidatos(); pintarTablaCandidatos(); }
      modoClic = false;
      el("btn-clic").setAttribute("aria-pressed", "false");
      el("btn-clic").textContent = "Añadir candidato con clic en el mapa";
    });
  });

  el("btn-limpiar").addEventListener("click", function () {
    candidatos = [];
    pintarMarcadoresCandidatos();
    pintarTablaCandidatos();
  });

  el("btn-informe-html").addEventListener("click", generarInformeHTML);
  el("btn-informe-json").addEventListener("click", function () {
    descargar("informe-recarga-madrid.json", JSON.stringify(datosInforme(), null, 2), "application/json");
  });

  cargarDatos();
})();
