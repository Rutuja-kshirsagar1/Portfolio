(function () {
    'use strict';

    // Skip for people who prefer reduced motion
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    var isSmall = window.innerWidth < 768;

    var config = {
        SIM_RESOLUTION: 128,
        DYE_RESOLUTION: isSmall ? 512 : 1024,
        DENSITY_DISSIPATION: 3.5,   // how fast the ink fades (higher = faster)
        VELOCITY_DISSIPATION: 2,
        PRESSURE: 0.1,
        PRESSURE_ITERATIONS: 20,
        CURL: 3,                    // swirliness
        SPLAT_RADIUS: 0.2,
        SPLAT_FORCE: 6000,
        SHADING: true,
        COLOR_UPDATE_SPEED: 10,
        TRAIL_INTENSITY: 0.3,       // brightness of the cursor trail
        CLICK_INTENSITY: 1.5,       // brightness of the click splash
        HUE_MIN: 0.5,               // cyan
        HUE_MAX: 0.78,              // purple (matches portfolio palette)
        IDLE_STOP_MS: 5000          // stop rendering after this much inactivity
    };

    var canvas = document.createElement('canvas');
    canvas.id = 'splash-cursor';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText =
        'position:fixed;top:0;left:0;width:100vw;height:100vh;pointer-events:none;z-index:1500;';

    function Pointer() {
        this.initialized = false;
        this.down = false;
        this.moved = false;
        this.texcoordX = 0;
        this.texcoordY = 0;
        this.prevTexcoordX = 0;
        this.prevTexcoordY = 0;
        this.deltaX = 0;
        this.deltaY = 0;
        this.color = { r: 0, g: 0, b: 0 };
    }
    var pointer = new Pointer();

    var gl, ext;
    try {
        var ctx = getWebGLContext(canvas);
        gl = ctx.gl;
        ext = ctx.ext;
    } catch (e) {
        return;
    }
    if (!gl) return;
    if (!ext.formatRGBA || !ext.formatRG || !ext.formatR) return;
    if (!ext.supportLinearFiltering) {
        config.DYE_RESOLUTION = 256;
        config.SHADING = false;
    }

    document.body.appendChild(canvas);

    function getWebGLContext(canvas) {
        var params = { alpha: true, depth: false, stencil: false, antialias: false, preserveDrawingBuffer: false };
        var gl = canvas.getContext('webgl2', params);
        var isWebGL2 = !!gl;
        if (!isWebGL2) {
            gl = canvas.getContext('webgl', params) || canvas.getContext('experimental-webgl', params);
        }
        if (!gl) return { gl: null, ext: null };

        var halfFloat, supportLinearFiltering;
        if (isWebGL2) {
            gl.getExtension('EXT_color_buffer_float');
            gl.getExtension('EXT_color_buffer_half_float');
            supportLinearFiltering = gl.getExtension('OES_texture_float_linear');
        } else {
            halfFloat = gl.getExtension('OES_texture_half_float');
            supportLinearFiltering = gl.getExtension('OES_texture_half_float_linear');
        }

        gl.clearColor(0.0, 0.0, 0.0, 1.0);

        var halfFloatTexType = isWebGL2 ? gl.HALF_FLOAT : (halfFloat && halfFloat.HALF_FLOAT_OES);
        var formatRGBA, formatRG, formatR;

        if (isWebGL2) {
            formatRGBA = getSupportedFormat(gl, gl.RGBA16F, gl.RGBA, halfFloatTexType);
            formatRG = getSupportedFormat(gl, gl.RG16F, gl.RG, halfFloatTexType);
            formatR = getSupportedFormat(gl, gl.R16F, gl.RED, halfFloatTexType);
        } else {
            formatRGBA = getSupportedFormat(gl, gl.RGBA, gl.RGBA, halfFloatTexType);
            formatRG = formatRGBA;
            formatR = formatRGBA;
        }

        return {
            gl: gl,
            ext: {
                formatRGBA: formatRGBA,
                formatRG: formatRG,
                formatR: formatR,
                halfFloatTexType: halfFloatTexType,
                supportLinearFiltering: !!supportLinearFiltering
            }
        };
    }

    function getSupportedFormat(gl, internalFormat, format, type) {
        if (!supportRenderTextureFormat(gl, internalFormat, format, type)) {
            switch (internalFormat) {
                case gl.R16F: return getSupportedFormat(gl, gl.RG16F, gl.RG, type);
                case gl.RG16F: return getSupportedFormat(gl, gl.RGBA16F, gl.RGBA, type);
                default: return null;
            }
        }
        return { internalFormat: internalFormat, format: format };
    }

    function supportRenderTextureFormat(gl, internalFormat, format, type) {
        var texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, 4, 4, 0, format, type, null);

        var fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        var status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(fbo);
        gl.deleteTexture(texture);
        return status === gl.FRAMEBUFFER_COMPLETE;
    }

    /* ---------- Shaders ---------- */

    function compileShader(type, source, keywords) {
        if (keywords) {
            var kw = '';
            keywords.forEach(function (k) { kw += '#define ' + k + '\n'; });
            source = kw + source;
        }
        var shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
            throw new Error(gl.getShaderInfoLog(shader));
        }
        return shader;
    }

    function createProgram(vertexShader, fragmentShader) {
        var program = gl.createProgram();
        gl.attachShader(program, vertexShader);
        gl.attachShader(program, fragmentShader);
        gl.bindAttribLocation(program, 0, 'aPosition');
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            throw new Error(gl.getProgramInfoLog(program));
        }
        return program;
    }

    function getUniforms(program) {
        var uniforms = {};
        var count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
        for (var i = 0; i < count; i++) {
            var name = gl.getActiveUniform(program, i).name;
            uniforms[name] = gl.getUniformLocation(program, name);
        }
        return uniforms;
    }

    function Program(vertexShader, fragmentShader) {
        this.program = createProgram(vertexShader, fragmentShader);
        this.uniforms = getUniforms(this.program);
    }
    Program.prototype.bind = function () { gl.useProgram(this.program); };

    var baseVertexShader, copyProgram, clearProgram, splatProgram, advectionProgram,
        divergenceProgram, curlProgram, vorticityProgram, pressureProgram,
        gradienSubtractProgram, displayProgram;

    try {
        baseVertexShader = compileShader(gl.VERTEX_SHADER, [
            'precision highp float;',
            'attribute vec2 aPosition;',
            'varying vec2 vUv;',
            'varying vec2 vL;',
            'varying vec2 vR;',
            'varying vec2 vT;',
            'varying vec2 vB;',
            'uniform vec2 texelSize;',
            'void main () {',
            '    vUv = aPosition * 0.5 + 0.5;',
            '    vL = vUv - vec2(texelSize.x, 0.0);',
            '    vR = vUv + vec2(texelSize.x, 0.0);',
            '    vT = vUv + vec2(0.0, texelSize.y);',
            '    vB = vUv - vec2(0.0, texelSize.y);',
            '    gl_Position = vec4(aPosition, 0.0, 1.0);',
            '}'
        ].join('\n'));

        var copyShader = compileShader(gl.FRAGMENT_SHADER, [
            'precision mediump float;',
            'precision mediump sampler2D;',
            'varying highp vec2 vUv;',
            'uniform sampler2D uTexture;',
            'void main () {',
            '    gl_FragColor = texture2D(uTexture, vUv);',
            '}'
        ].join('\n'));

        var clearShader = compileShader(gl.FRAGMENT_SHADER, [
            'precision mediump float;',
            'precision mediump sampler2D;',
            'varying highp vec2 vUv;',
            'uniform sampler2D uTexture;',
            'uniform float value;',
            'void main () {',
            '    gl_FragColor = value * texture2D(uTexture, vUv);',
            '}'
        ].join('\n'));

        var displayShaderSource = [
            'precision highp float;',
            'precision highp sampler2D;',
            'varying vec2 vUv;',
            'varying vec2 vL;',
            'varying vec2 vR;',
            'varying vec2 vT;',
            'varying vec2 vB;',
            'uniform sampler2D uTexture;',
            'uniform vec2 texelSize;',
            'void main () {',
            '    vec3 c = texture2D(uTexture, vUv).rgb;',
            '#ifdef SHADING',
            '    vec3 lc = texture2D(uTexture, vL).rgb;',
            '    vec3 rc = texture2D(uTexture, vR).rgb;',
            '    vec3 tc = texture2D(uTexture, vT).rgb;',
            '    vec3 bc = texture2D(uTexture, vB).rgb;',
            '    float dx = length(rc) - length(lc);',
            '    float dy = length(tc) - length(bc);',
            '    vec3 n = normalize(vec3(dx, dy, length(texelSize)));',
            '    vec3 l = vec3(0.0, 0.0, 1.0);',
            '    float diffuse = clamp(dot(n, l) + 0.7, 0.7, 1.0);',
            '    c *= diffuse;',
            '#endif',
            '    float a = max(c.r, max(c.g, c.b));',
            '    gl_FragColor = vec4(c, a);',
            '}'
        ].join('\n');

        var splatShader = compileShader(gl.FRAGMENT_SHADER, [
            'precision highp float;',
            'precision highp sampler2D;',
            'varying vec2 vUv;',
            'uniform sampler2D uTarget;',
            'uniform float aspectRatio;',
            'uniform vec3 color;',
            'uniform vec2 point;',
            'uniform float radius;',
            'void main () {',
            '    vec2 p = vUv - point.xy;',
            '    p.x *= aspectRatio;',
            '    vec3 splat = exp(-dot(p, p) / radius) * color;',
            '    vec3 base = texture2D(uTarget, vUv).xyz;',
            '    gl_FragColor = vec4(base + splat, 1.0);',
            '}'
        ].join('\n'));

        var advectionShader = compileShader(gl.FRAGMENT_SHADER, [
            'precision highp float;',
            'precision highp sampler2D;',
            'varying vec2 vUv;',
            'uniform sampler2D uVelocity;',
            'uniform sampler2D uSource;',
            'uniform vec2 texelSize;',
            'uniform vec2 dyeTexelSize;',
            'uniform float dt;',
            'uniform float dissipation;',
            'vec4 bilerp (sampler2D sam, vec2 uv, vec2 tsize) {',
            '    vec2 st = uv / tsize - 0.5;',
            '    vec2 iuv = floor(st);',
            '    vec2 fuv = fract(st);',
            '    vec4 a = texture2D(sam, (iuv + vec2(0.5, 0.5)) * tsize);',
            '    vec4 b = texture2D(sam, (iuv + vec2(1.5, 0.5)) * tsize);',
            '    vec4 c = texture2D(sam, (iuv + vec2(0.5, 1.5)) * tsize);',
            '    vec4 d = texture2D(sam, (iuv + vec2(1.5, 1.5)) * tsize);',
            '    return mix(mix(a, b, fuv.x), mix(c, d, fuv.x), fuv.y);',
            '}',
            'void main () {',
            '#ifdef MANUAL_FILTERING',
            '    vec2 coord = vUv - dt * bilerp(uVelocity, vUv, texelSize).xy * texelSize;',
            '    vec4 result = bilerp(uSource, coord, dyeTexelSize);',
            '#else',
            '    vec2 coord = vUv - dt * texture2D(uVelocity, vUv).xy * texelSize;',
            '    vec4 result = texture2D(uSource, coord);',
            '#endif',
            '    float decay = 1.0 + dissipation * dt;',
            '    gl_FragColor = result / decay;',
            '}'
        ].join('\n'), ext.supportLinearFiltering ? null : ['MANUAL_FILTERING']);

        var divergenceShader = compileShader(gl.FRAGMENT_SHADER, [
            'precision mediump float;',
            'precision mediump sampler2D;',
            'varying highp vec2 vUv;',
            'varying highp vec2 vL;',
            'varying highp vec2 vR;',
            'varying highp vec2 vT;',
            'varying highp vec2 vB;',
            'uniform sampler2D uVelocity;',
            'void main () {',
            '    float L = texture2D(uVelocity, vL).x;',
            '    float R = texture2D(uVelocity, vR).x;',
            '    float T = texture2D(uVelocity, vT).y;',
            '    float B = texture2D(uVelocity, vB).y;',
            '    vec2 C = texture2D(uVelocity, vUv).xy;',
            '    if (vL.x < 0.0) { L = -C.x; }',
            '    if (vR.x > 1.0) { R = -C.x; }',
            '    if (vT.y > 1.0) { T = -C.y; }',
            '    if (vB.y < 0.0) { B = -C.y; }',
            '    float div = 0.5 * (R - L + T - B);',
            '    gl_FragColor = vec4(div, 0.0, 0.0, 1.0);',
            '}'
        ].join('\n'));

        var curlShader = compileShader(gl.FRAGMENT_SHADER, [
            'precision mediump float;',
            'precision mediump sampler2D;',
            'varying highp vec2 vUv;',
            'varying highp vec2 vL;',
            'varying highp vec2 vR;',
            'varying highp vec2 vT;',
            'varying highp vec2 vB;',
            'uniform sampler2D uVelocity;',
            'void main () {',
            '    float L = texture2D(uVelocity, vL).y;',
            '    float R = texture2D(uVelocity, vR).y;',
            '    float T = texture2D(uVelocity, vT).x;',
            '    float B = texture2D(uVelocity, vB).x;',
            '    float vorticity = R - L - T + B;',
            '    gl_FragColor = vec4(0.5 * vorticity, 0.0, 0.0, 1.0);',
            '}'
        ].join('\n'));

        var vorticityShader = compileShader(gl.FRAGMENT_SHADER, [
            'precision highp float;',
            'precision highp sampler2D;',
            'varying vec2 vUv;',
            'varying vec2 vL;',
            'varying vec2 vR;',
            'varying vec2 vT;',
            'varying vec2 vB;',
            'uniform sampler2D uVelocity;',
            'uniform sampler2D uCurl;',
            'uniform float curl;',
            'uniform float dt;',
            'void main () {',
            '    float L = texture2D(uCurl, vL).x;',
            '    float R = texture2D(uCurl, vR).x;',
            '    float T = texture2D(uCurl, vT).x;',
            '    float B = texture2D(uCurl, vB).x;',
            '    float C = texture2D(uCurl, vUv).x;',
            '    vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));',
            '    force /= length(force) + 0.0001;',
            '    force *= curl * C;',
            '    force.y *= -1.0;',
            '    vec2 velocity = texture2D(uVelocity, vUv).xy;',
            '    velocity += force * dt;',
            '    velocity = min(max(velocity, -1000.0), 1000.0);',
            '    gl_FragColor = vec4(velocity, 0.0, 1.0);',
            '}'
        ].join('\n'));

        var pressureShader = compileShader(gl.FRAGMENT_SHADER, [
            'precision mediump float;',
            'precision mediump sampler2D;',
            'varying highp vec2 vUv;',
            'varying highp vec2 vL;',
            'varying highp vec2 vR;',
            'varying highp vec2 vT;',
            'varying highp vec2 vB;',
            'uniform sampler2D uPressure;',
            'uniform sampler2D uDivergence;',
            'void main () {',
            '    float L = texture2D(uPressure, vL).x;',
            '    float R = texture2D(uPressure, vR).x;',
            '    float T = texture2D(uPressure, vT).x;',
            '    float B = texture2D(uPressure, vB).x;',
            '    float divergence = texture2D(uDivergence, vUv).x;',
            '    float pressure = (L + R + B + T - divergence) * 0.25;',
            '    gl_FragColor = vec4(pressure, 0.0, 0.0, 1.0);',
            '}'
        ].join('\n'));

        var gradientSubtractShader = compileShader(gl.FRAGMENT_SHADER, [
            'precision mediump float;',
            'precision mediump sampler2D;',
            'varying highp vec2 vUv;',
            'varying highp vec2 vL;',
            'varying highp vec2 vR;',
            'varying highp vec2 vT;',
            'varying highp vec2 vB;',
            'uniform sampler2D uPressure;',
            'uniform sampler2D uVelocity;',
            'void main () {',
            '    float L = texture2D(uPressure, vL).x;',
            '    float R = texture2D(uPressure, vR).x;',
            '    float T = texture2D(uPressure, vT).x;',
            '    float B = texture2D(uPressure, vB).x;',
            '    vec2 velocity = texture2D(uVelocity, vUv).xy;',
            '    velocity.xy -= vec2(R - L, T - B);',
            '    gl_FragColor = vec4(velocity, 0.0, 1.0);',
            '}'
        ].join('\n'));

        copyProgram = new Program(baseVertexShader, copyShader);
        clearProgram = new Program(baseVertexShader, clearShader);
        splatProgram = new Program(baseVertexShader, splatShader);
        advectionProgram = new Program(baseVertexShader, advectionShader);
        divergenceProgram = new Program(baseVertexShader, divergenceShader);
        curlProgram = new Program(baseVertexShader, curlShader);
        vorticityProgram = new Program(baseVertexShader, vorticityShader);
        pressureProgram = new Program(baseVertexShader, pressureShader);
        gradienSubtractProgram = new Program(baseVertexShader, gradientSubtractShader);
        displayProgram = new Program(
            baseVertexShader,
            compileShader(gl.FRAGMENT_SHADER, displayShaderSource, config.SHADING ? ['SHADING'] : null)
        );
    } catch (err) {
        console.warn('Splash cursor disabled:', err && err.message);
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
        return;
    }

    /* ---------- Fullscreen quad + framebuffers ---------- */

    var blit = (function () {
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, -1, 1, 1, 1, 1, -1]), gl.STATIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.enableVertexAttribArray(0);

        return function (target, doClear) {
            if (!target) {
                gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            } else {
                gl.viewport(0, 0, target.width, target.height);
                gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
            }
            if (doClear) {
                gl.clearColor(0.0, 0.0, 0.0, 1.0);
                gl.clear(gl.COLOR_BUFFER_BIT);
            }
            gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
        };
    })();

    var dye, velocity, divergence, curl, pressure;

    function createFBO(w, h, internalFormat, format, type, param) {
        gl.activeTexture(gl.TEXTURE0);
        var texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, param);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, param);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, format, type, null);

        var fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        gl.viewport(0, 0, w, h);
        gl.clear(gl.COLOR_BUFFER_BIT);

        return {
            texture: texture,
            fbo: fbo,
            width: w,
            height: h,
            texelSizeX: 1.0 / w,
            texelSizeY: 1.0 / h,
            attach: function (id) {
                gl.activeTexture(gl.TEXTURE0 + id);
                gl.bindTexture(gl.TEXTURE_2D, texture);
                return id;
            }
        };
    }

    function createDoubleFBO(w, h, internalFormat, format, type, param) {
        var fbo1 = createFBO(w, h, internalFormat, format, type, param);
        var fbo2 = createFBO(w, h, internalFormat, format, type, param);
        return {
            width: w,
            height: h,
            texelSizeX: fbo1.texelSizeX,
            texelSizeY: fbo1.texelSizeY,
            read: fbo1,
            write: fbo2,
            swap: function () {
                var t = this.read;
                this.read = this.write;
                this.write = t;
            }
        };
    }

    function resizeFBO(target, w, h, internalFormat, format, type, param) {
        var newFBO = createFBO(w, h, internalFormat, format, type, param);
        copyProgram.bind();
        gl.uniform1i(copyProgram.uniforms.uTexture, target.attach(0));
        blit(newFBO);
        return newFBO;
    }

    function resizeDoubleFBO(target, w, h, internalFormat, format, type, param) {
        if (target.width === w && target.height === h) return target;
        target.read = resizeFBO(target.read, w, h, internalFormat, format, type, param);
        target.write = createFBO(w, h, internalFormat, format, type, param);
        target.width = w;
        target.height = h;
        target.texelSizeX = 1.0 / w;
        target.texelSizeY = 1.0 / h;
        return target;
    }

    function getResolution(resolution) {
        var aspectRatio = gl.drawingBufferWidth / gl.drawingBufferHeight;
        if (aspectRatio < 1) aspectRatio = 1.0 / aspectRatio;
        var min = Math.round(resolution);
        var max = Math.round(resolution * aspectRatio);
        if (gl.drawingBufferWidth > gl.drawingBufferHeight) return { width: max, height: min };
        return { width: min, height: max };
    }

    function initFramebuffers() {
        var simRes = getResolution(config.SIM_RESOLUTION);
        var dyeRes = getResolution(config.DYE_RESOLUTION);
        var texType = ext.halfFloatTexType;
        var rgba = ext.formatRGBA;
        var rg = ext.formatRG;
        var r = ext.formatR;
        var filtering = ext.supportLinearFiltering ? gl.LINEAR : gl.NEAREST;

        gl.disable(gl.BLEND);

        dye = dye
            ? resizeDoubleFBO(dye, dyeRes.width, dyeRes.height, rgba.internalFormat, rgba.format, texType, filtering)
            : createDoubleFBO(dyeRes.width, dyeRes.height, rgba.internalFormat, rgba.format, texType, filtering);

        velocity = velocity
            ? resizeDoubleFBO(velocity, simRes.width, simRes.height, rg.internalFormat, rg.format, texType, filtering)
            : createDoubleFBO(simRes.width, simRes.height, rg.internalFormat, rg.format, texType, filtering);

        divergence = createFBO(simRes.width, simRes.height, r.internalFormat, r.format, texType, gl.NEAREST);
        curl = createFBO(simRes.width, simRes.height, r.internalFormat, r.format, texType, gl.NEAREST);
        pressure = createDoubleFBO(simRes.width, simRes.height, r.internalFormat, r.format, texType, gl.NEAREST);
    }

    /* ---------- Simulation loop ---------- */

    var lastUpdateTime = Date.now();
    var colorUpdateTimer = 0.0;
    var lastInput = Date.now();
    var running = false;

    function scaleByPixelRatio(input) {
        var ratio = Math.min(window.devicePixelRatio || 1, 2);
        return Math.floor(input * ratio);
    }

    function resizeCanvas() {
        var width = scaleByPixelRatio(canvas.clientWidth);
        var height = scaleByPixelRatio(canvas.clientHeight);
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
            return true;
        }
        return false;
    }

    function wrap(value, min, max) {
        var range = max - min;
        if (range === 0) return min;
        return ((value - min) % range) + min;
    }

    function updateFrame() {
        if (!running) return;
        if (Date.now() - lastInput > config.IDLE_STOP_MS) {
            running = false;           // nothing happening: stop rendering to save battery
            return;
        }
        var dt = calcDeltaTime();
        if (resizeCanvas()) initFramebuffers();
        updateColors(dt);
        applyInputs();
        step(dt);
        render();
        requestAnimationFrame(updateFrame);
    }

    function wake() {
        lastInput = Date.now();
        if (!running) {
            running = true;
            lastUpdateTime = Date.now();
            requestAnimationFrame(updateFrame);
        }
    }

    function calcDeltaTime() {
        var now = Date.now();
        var dt = (now - lastUpdateTime) / 1000;
        dt = Math.min(dt, 0.016666);
        lastUpdateTime = now;
        return dt;
    }

    function updateColors(dt) {
        colorUpdateTimer += dt * config.COLOR_UPDATE_SPEED;
        if (colorUpdateTimer >= 1) {
            colorUpdateTimer = wrap(colorUpdateTimer, 0, 1);
            pointer.color = generateColor(config.TRAIL_INTENSITY);
        }
    }

    function applyInputs() {
        if (pointer.moved) {
            pointer.moved = false;
            splatPointer(pointer);
        }
    }

    function step(dt) {
        gl.disable(gl.BLEND);

        curlProgram.bind();
        gl.uniform2f(curlProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
        gl.uniform1i(curlProgram.uniforms.uVelocity, velocity.read.attach(0));
        blit(curl);

        vorticityProgram.bind();
        gl.uniform2f(vorticityProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
        gl.uniform1i(vorticityProgram.uniforms.uVelocity, velocity.read.attach(0));
        gl.uniform1i(vorticityProgram.uniforms.uCurl, curl.attach(1));
        gl.uniform1f(vorticityProgram.uniforms.curl, config.CURL);
        gl.uniform1f(vorticityProgram.uniforms.dt, dt);
        blit(velocity.write);
        velocity.swap();

        divergenceProgram.bind();
        gl.uniform2f(divergenceProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
        gl.uniform1i(divergenceProgram.uniforms.uVelocity, velocity.read.attach(0));
        blit(divergence);

        clearProgram.bind();
        gl.uniform1i(clearProgram.uniforms.uTexture, pressure.read.attach(0));
        gl.uniform1f(clearProgram.uniforms.value, config.PRESSURE);
        blit(pressure.write);
        pressure.swap();

        pressureProgram.bind();
        gl.uniform2f(pressureProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
        gl.uniform1i(pressureProgram.uniforms.uDivergence, divergence.attach(0));
        for (var i = 0; i < config.PRESSURE_ITERATIONS; i++) {
            gl.uniform1i(pressureProgram.uniforms.uPressure, pressure.read.attach(1));
            blit(pressure.write);
            pressure.swap();
        }

        gradienSubtractProgram.bind();
        gl.uniform2f(gradienSubtractProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
        gl.uniform1i(gradienSubtractProgram.uniforms.uPressure, pressure.read.attach(0));
        gl.uniform1i(gradienSubtractProgram.uniforms.uVelocity, velocity.read.attach(1));
        blit(velocity.write);
        velocity.swap();

        advectionProgram.bind();
        gl.uniform2f(advectionProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
        if (!ext.supportLinearFiltering) {
            gl.uniform2f(advectionProgram.uniforms.dyeTexelSize, velocity.texelSizeX, velocity.texelSizeY);
        }
        var velocityId = velocity.read.attach(0);
        gl.uniform1i(advectionProgram.uniforms.uVelocity, velocityId);
        gl.uniform1i(advectionProgram.uniforms.uSource, velocityId);
        gl.uniform1f(advectionProgram.uniforms.dt, dt);
        gl.uniform1f(advectionProgram.uniforms.dissipation, config.VELOCITY_DISSIPATION);
        blit(velocity.write);
        velocity.swap();

        if (!ext.supportLinearFiltering) {
            gl.uniform2f(advectionProgram.uniforms.dyeTexelSize, dye.texelSizeX, dye.texelSizeY);
        }
        gl.uniform1i(advectionProgram.uniforms.uVelocity, velocity.read.attach(0));
        gl.uniform1i(advectionProgram.uniforms.uSource, dye.read.attach(1));
        gl.uniform1f(advectionProgram.uniforms.dissipation, config.DENSITY_DISSIPATION);
        blit(dye.write);
        dye.swap();
    }

    function render() {
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.enable(gl.BLEND);
        displayProgram.bind();
        if (config.SHADING) {
            gl.uniform2f(displayProgram.uniforms.texelSize, 1.0 / gl.drawingBufferWidth, 1.0 / gl.drawingBufferHeight);
        }
        gl.uniform1i(displayProgram.uniforms.uTexture, dye.read.attach(0));
        blit(null);
    }

    /* ---------- Splats & input ---------- */

    function splatPointer(p) {
        var dx = p.deltaX * config.SPLAT_FORCE;
        var dy = p.deltaY * config.SPLAT_FORCE;
        splat(p.texcoordX, p.texcoordY, dx, dy, p.color);
    }

    function clickSplat(p) {
        var color = generateColor(config.CLICK_INTENSITY);
        var dx = 10 * (Math.random() - 0.5);
        var dy = 30 * (Math.random() - 0.5);
        splat(p.texcoordX, p.texcoordY, dx, dy, color);
    }

    function splat(x, y, dx, dy, color) {
        splatProgram.bind();
        gl.uniform1i(splatProgram.uniforms.uTarget, velocity.read.attach(0));
        gl.uniform1f(splatProgram.uniforms.aspectRatio, canvas.width / canvas.height);
        gl.uniform2f(splatProgram.uniforms.point, x, y);
        gl.uniform3f(splatProgram.uniforms.color, dx, dy, 0.0);
        gl.uniform1f(splatProgram.uniforms.radius, correctRadius(config.SPLAT_RADIUS / 100.0));
        blit(velocity.write);
        velocity.swap();

        gl.uniform1i(splatProgram.uniforms.uTarget, dye.read.attach(0));
        gl.uniform3f(splatProgram.uniforms.color, color.r, color.g, color.b);
        blit(dye.write);
        dye.swap();
    }

    function correctRadius(radius) {
        var aspectRatio = canvas.width / canvas.height;
        if (aspectRatio > 1) radius *= aspectRatio;
        return radius;
    }

    function correctDeltaX(delta) {
        var aspectRatio = canvas.width / canvas.height;
        if (aspectRatio < 1) delta *= aspectRatio;
        return delta;
    }

    function correctDeltaY(delta) {
        var aspectRatio = canvas.width / canvas.height;
        if (aspectRatio > 1) delta /= aspectRatio;
        return delta;
    }

    function updatePointerDownData(p, posX, posY) {
        p.down = true;
        p.moved = false;
        p.texcoordX = posX / canvas.width;
        p.texcoordY = 1.0 - posY / canvas.height;
        p.prevTexcoordX = p.texcoordX;
        p.prevTexcoordY = p.texcoordY;
        p.deltaX = 0;
        p.deltaY = 0;
        p.initialized = true;
        p.color = generateColor(config.TRAIL_INTENSITY);
    }

    function updatePointerMoveData(p, posX, posY) {
        var tx = posX / canvas.width;
        var ty = 1.0 - posY / canvas.height;
        if (!p.initialized) {
            // first move: don't draw a streak from the corner of the screen
            p.texcoordX = p.prevTexcoordX = tx;
            p.texcoordY = p.prevTexcoordY = ty;
            p.initialized = true;
            p.color = generateColor(config.TRAIL_INTENSITY);
            return;
        }
        p.prevTexcoordX = p.texcoordX;
        p.prevTexcoordY = p.texcoordY;
        p.texcoordX = tx;
        p.texcoordY = ty;
        p.deltaX = correctDeltaX(p.texcoordX - p.prevTexcoordX);
        p.deltaY = correctDeltaY(p.texcoordY - p.prevTexcoordY);
        p.moved = Math.abs(p.deltaX) > 0 || Math.abs(p.deltaY) > 0;
    }

    function HSVtoRGB(h, s, v) {
        var r, g, b;
        var i = Math.floor(h * 6);
        var f = h * 6 - i;
        var p = v * (1 - s);
        var q = v * (1 - f * s);
        var t = v * (1 - (1 - f) * s);
        switch (i % 6) {
            case 0: r = v; g = t; b = p; break;
            case 1: r = q; g = v; b = p; break;
            case 2: r = p; g = v; b = t; break;
            case 3: r = p; g = q; b = v; break;
            case 4: r = t; g = p; b = v; break;
            default: r = v; g = p; b = q; break;
        }
        return { r: r, g: g, b: b };
    }

    function generateColor(intensity) {
        var hue = config.HUE_MIN + Math.random() * (config.HUE_MAX - config.HUE_MIN);
        var c = HSVtoRGB(hue, 1.0, 1.0);
        c.r *= intensity;
        c.g *= intensity;
        c.b *= intensity;
        return c;
    }

    function ensureSized() {
        if (resizeCanvas() || !dye) initFramebuffers();
    }

    window.addEventListener('mousemove', function (e) {
        ensureSized();
        updatePointerMoveData(pointer, scaleByPixelRatio(e.clientX), scaleByPixelRatio(e.clientY));
        wake();
    });

    window.addEventListener('mousedown', function (e) {
        ensureSized();
        updatePointerDownData(pointer, scaleByPixelRatio(e.clientX), scaleByPixelRatio(e.clientY));
        clickSplat(pointer);
        wake();
    });

    window.addEventListener('touchstart', function (e) {
        ensureSized();
        var t = e.targetTouches[0];
        if (!t) return;
        updatePointerDownData(pointer, scaleByPixelRatio(t.clientX), scaleByPixelRatio(t.clientY));
        clickSplat(pointer);
        wake();
    }, { passive: true });

    window.addEventListener('touchmove', function (e) {
        var t = e.targetTouches[0];
        if (!t) return;
        ensureSized();
        updatePointerMoveData(pointer, scaleByPixelRatio(t.clientX), scaleByPixelRatio(t.clientY));
        wake();
    }, { passive: true });

    window.addEventListener('mouseup', function () { pointer.down = false; });
    window.addEventListener('touchend', function () { pointer.down = false; });

    // Initial setup (loop starts on first interaction)
    resizeCanvas();
    initFramebuffers();
    pointer.color = generateColor(config.TRAIL_INTENSITY);
})();

// Initialize particles.js
document.addEventListener('DOMContentLoaded', function() {
    particlesJS('particles-js', {
        particles: {
            number: { value: 80, density: { enable: true, value_area: 800 } },
            color: { value: "#ffffff" },
            shape: { type: "circle" },
            opacity: { value: 0.5, random: true },
            size: { value: 3, random: true },
            line_linked: {
                enable: true,
                distance: 150,
                color: "#ffffff",
                opacity: 0.4,
                width: 1
            },
            move: {
                enable: true,
                speed: 2,
                direction: "none",
                random: true,
                straight: false,
                out_mode: "out",
                bounce: false
            }
        },
        interactivity: {
            detect_on: "canvas",
            events: {
                onhover: { enable: true, mode: "repulse" },
                onclick: { enable: true, mode: "push" },
                resize: true
            }
        },
        retina_detect: true
    });
});

// Navigation scroll effect
window.addEventListener('scroll', function() {
    const header = document.querySelector('header');
    if (window.scrollY > 50) {
        header.classList.add('scrolled');
    } else {
        header.classList.remove('scrolled');
    }
});

// Mobile menu toggle
const hamburger = document.querySelector('.hamburger');
const navLinks = document.querySelector('.nav-links');

hamburger.addEventListener('click', function() {
    navLinks.classList.toggle('active');
    hamburger.innerHTML = navLinks.classList.contains('active') ? 
        '<i class="fas fa-times"></i>' : '<i class="fas fa-bars"></i>';
});

// Close mobile menu when clicking on a link
document.querySelectorAll('.nav-links a').forEach(link => {
    link.addEventListener('click', function() {
        navLinks.classList.remove('active');
        hamburger.innerHTML = '<i class="fas fa-bars"></i>';
    });
});

// Animate skill bars on scroll
function animateSkillBars() {
    const skillBars = document.querySelectorAll('.skill-progress');
    skillBars.forEach(bar => {
        const width = bar.getAttribute('data-width');
        bar.style.width = width;
    });
}

// Initialize GSAP animations
gsap.registerPlugin(ScrollTrigger);

// Animate elements on scroll
gsap.utils.toArray('.skill-category, .cert-card, .project-card').forEach(item => {
    gsap.fromTo(item, 
        { opacity: 0, y: 50 },
        { 
            opacity: 1, 
            y: 0, 
            duration: 0.8, 
            scrollTrigger: {
                trigger: item,
                start: 'top 80%',
                toggleActions: 'play none none reverse'
            }
        }
    );
});

// Animate skill bars when skills section is in view
ScrollTrigger.create({
    trigger: '#skills',
    start: 'top 70%',
    onEnter: animateSkillBars,
    once: true
}); 

// Form submission
document.getElementById('contactForm').addEventListener('submit', function(e) {
    // FormSubmit will handle the submission, we just need basic validation
    const name = document.getElementById('name').value;
    const email = document.getElementById('email').value;
    const message = document.getElementById('message').value;
    
    if (!name || !email || !message) {
        e.preventDefault();
        alert('Please fill in all fields.');
    }
    // If validation passes, FormSubmit will handle the rest
});


// Storytelling animations
        gsap.utils.toArray('.story-section').forEach(section => {
            gsap.fromTo(section, 
                { opacity: 0 },
                { 
                    opacity: 1, 
                    duration: 1, 
                    scrollTrigger: {
                        trigger: section,
                        start: 'top 80%',
                        toggleActions: 'play none none reverse'
                    }
                }
            );
        });

        // Timeline animations
        gsap.utils.toArray('.timeline-item').forEach((item, i) => {
            gsap.fromTo(item, 
                { opacity: 0, x: i % 2 === 0 ? -50 : 50 },
                { 
                    opacity: 1, 
                    x: 0, 
                    duration: 0.8, 
                    scrollTrigger: {
                        trigger: item,
                        start: 'top 80%',
                        toggleActions: 'play none none reverse'
                    }
                }
            );
        });

        // internship section

document.addEventListener('DOMContentLoaded', function() {
            const scroller = document.getElementById('internshipScroller');
            const scrollLeftBtn = document.getElementById('scrollLeft');
            const scrollRightBtn = document.getElementById('scrollRight');
            const indicatorsContainer = document.getElementById('indicators');
            
            // Create indicators based on number of internship cards
            const cards = document.querySelectorAll('.internship-card');
            cards.forEach((_, index) => {
                const indicator = document.createElement('div');
                indicator.classList.add('indicator');
                if (index === 0) indicator.classList.add('active');
                indicator.addEventListener('click', () => {
                    scrollToCard(index);
                });
                indicatorsContainer.appendChild(indicator);
            });
            
            const indicators = document.querySelectorAll('.indicator');
            
            // Scroll to specific card
            function scrollToCard(index) {
                const card = cards[index];
                const scrollPosition = card.offsetLeft - scroller.offsetLeft;
                scroller.scrollTo({
                    left: scrollPosition,
                    behavior: 'smooth'
                });
                updateIndicators(index);
            }
            
            // Update active indicator
            function updateIndicators(activeIndex) {
                indicators.forEach((indicator, index) => {
                    if (index === activeIndex) {
                        indicator.classList.add('active');
                    } else {
                        indicator.classList.remove('active');
                    }
                });
            }
            
            // Scroll left button
            scrollLeftBtn.addEventListener('click', () => {
                scroller.scrollBy({
                    left: -scroller.offsetWidth * 0.8,
                    behavior: 'smooth'
                });
            });
            
            // Scroll right button
            scrollRightBtn.addEventListener('click', () => {
                scroller.scrollBy({
                    left: scroller.offsetWidth * 0.8,
                    behavior: 'smooth'
                });
            });
            
            // Update indicators on scroll
            scroller.addEventListener('scroll', () => {
                const scrollPosition = scroller.scrollLeft;
                let activeIndex = 0;
                let minDistance = Infinity;
                
                cards.forEach((card, index) => {
                    const cardPosition = card.offsetLeft - scroller.offsetLeft;
                    const distance = Math.abs(cardPosition - scrollPosition);
                    
                    if (distance < minDistance) {
                        minDistance = distance;
                        activeIndex = index;
                    }
                });
                
                updateIndicators(activeIndex);
            });
            
        });
//project section 

 document.addEventListener('DOMContentLoaded', function() {
            const projectsViewport = document.getElementById('projectsViewport');
            const projectsScroller = document.getElementById('projectScroller');
            const projectsIndicatorsContainer = document.getElementById('projectsIndicators');
            
            const projectCards = document.querySelectorAll('.project-card');
            const cardWidth = projectCards[0].offsetWidth + 20; // width + margin
            const viewportWidth = projectsViewport.offsetWidth;
            const totalCards = projectCards.length;
            let currentPosition = 0;
            let maxPosition = Math.ceil((cardWidth * totalCards - viewportWidth) / cardWidth);
            let isDragging = false;
            let startPosition = 0;
            let currentTranslate = 0;
            let prevTranslate = 0;
            let animationID = 0;
            
            // Create indicators based on number of project pages
            for (let i = 0; i <= maxPosition; i++) {
                const indicator = document.createElement('div');
                indicator.classList.add('indicator');
                if (i === 0) indicator.classList.add('active');
                indicator.addEventListener('click', () => {
                    slideToPosition(i);
                });
                projectsIndicatorsContainer.appendChild(indicator);
            }
            
            const projectsIndicators = document.querySelectorAll('.indicator');
            
            // Slide to specific position
            function slideToPosition(position) {
                currentPosition = position;
                projectsScroller.style.transform = `translateX(-${currentPosition * cardWidth}px)`;
                updateIndicators();
            }
            
            // Update active indicator
            function updateIndicators() {
                projectsIndicators.forEach((indicator, index) => {
                    if (index === currentPosition) {
                        indicator.classList.add('active');
                    } else {
                        indicator.classList.remove('active');
                    }
                });
            }
            
            // Mouse events for desktop
            projectsViewport.addEventListener('mousedown', dragStart);
            projectsViewport.addEventListener('mousemove', drag);
            projectsViewport.addEventListener('mouseup', dragEnd);
            projectsViewport.addEventListener('mouseleave', dragEnd);
            
            // Touch events for mobile
            projectsViewport.addEventListener('touchstart', dragStart);
            projectsViewport.addEventListener('touchmove', drag);
            projectsViewport.addEventListener('touchend', dragEnd);
            
            // Prevent context menu
            projectsViewport.addEventListener('contextmenu', (e) => {
                e.preventDefault();
            });
            
            function dragStart(e) {
                if (e.type === 'touchstart') {
                    startPosition = e.touches[0].clientX;
                } else {
                    startPosition = e.clientX;
                    projectsViewport.style.cursor = 'grabbing';
                }
                
                isDragging = true;
                animationID = requestAnimationFrame(animation);
                projectsScroller.style.transition = 'none';
            }
            
            function drag(e) {
                if (!isDragging) return;
                
                let currentPositionX = 0;
                if (e.type === 'touchmove') {
                    currentPositionX = e.touches[0].clientX;
                } else {
                    currentPositionX = e.clientX;
                }
                
                const currentDrag = currentPositionX - startPosition;
                currentTranslate = prevTranslate + currentDrag;
            }
            
            function dragEnd() {
                isDragging = false;
                cancelAnimationFrame(animationID);
                projectsViewport.style.cursor = 'grab';
                
                const movedBy = currentTranslate - prevTranslate;
                
                if (movedBy < -100 && currentPosition < maxPosition) {
                    // Swipe left - go to next position
                    currentPosition += 1;
                } else if (movedBy > 100 && currentPosition > 0) {
                    // Swipe right - go to previous position
                    currentPosition -= 1;
                }
                
                slideToPosition(currentPosition);
                projectsScroller.style.transition = 'transform 0.5s cubic-bezier(0.23, 1, 0.32, 1)';
                prevTranslate = currentPosition * -cardWidth;
                currentTranslate = prevTranslate;
            }
            
            function animation() {
                projectsScroller.style.transform = `translateX(${currentTranslate}px)`;
                if (isDragging) {
                    requestAnimationFrame(animation);
                }
            }
            
            // Handle window resize
            window.addEventListener('resize', () => {
                const newViewportWidth = projectsViewport.offsetWidth;
                maxPosition = Math.ceil((cardWidth * totalCards - newViewportWidth) / cardWidth);
                
                // Recreate indicators
                projectsIndicatorsContainer.innerHTML = '';
                for (let i = 0; i <= maxPosition; i++) {
                    const indicator = document.createElement('div');
                    indicator.classList.add('indicator');
                    if (i === currentPosition) indicator.classList.add('active');
                    indicator.addEventListener('click', () => {
                        slideToPosition(i);
                    });
                    projectsIndicatorsContainer.appendChild(indicator);
                }
                
                // Adjust current position if it's now beyond max position
                if (currentPosition > maxPosition) {
                    currentPosition = maxPosition;
                }
                
                slideToPosition(currentPosition);
            });
            
            // Initialize
            updateIndicators();
        });

        //--
        // Certifications Section Horizontal Swipe
document.addEventListener('DOMContentLoaded', function() {
  const certificationsViewport = document.getElementById('certificationsViewport');
  const certificationsScroller = document.getElementById('certificationsScroller');
  const certificationsIndicatorsContainer = document.getElementById('certificationsIndicators');
  
  const certCards = document.querySelectorAll('.cert-card');
  const cardWidth = certCards[0].offsetWidth + 20; // width + margin
  const viewportWidth = certificationsViewport.offsetWidth;
  const totalCards = certCards.length;
  let currentPosition = 0;
  let maxPosition = Math.ceil((cardWidth * totalCards - viewportWidth) / cardWidth);
  let isDragging = false;
  let startPosition = 0;
  let currentTranslate = 0;
  let prevTranslate = 0;
  let animationID = 0;
  
  // Create indicators based on number of certification pages
  for (let i = 0; i <= maxPosition; i++) {
    const indicator = document.createElement('div');
    indicator.classList.add('cert-indicator');
    if (i === 0) indicator.classList.add('active');
    indicator.addEventListener('click', () => {
      slideToPosition(i);
    });
    certificationsIndicatorsContainer.appendChild(indicator);
  }
  
  const certificationsIndicators = document.querySelectorAll('.cert-indicator');
  
  // Slide to specific position
  function slideToPosition(position) {
    currentPosition = position;
    certificationsScroller.style.transform = `translateX(-${currentPosition * cardWidth}px)`;
    updateIndicators();
  }
  
  // Update active indicator
  function updateIndicators() {
    certificationsIndicators.forEach((indicator, index) => {
      if (index === currentPosition) {
        indicator.classList.add('active');
      } else {
        indicator.classList.remove('active');
      }
    });
  }
  
  // Mouse events for desktop
  certificationsViewport.addEventListener('mousedown', dragStart);
  certificationsViewport.addEventListener('mousemove', drag);
  certificationsViewport.addEventListener('mouseup', dragEnd);
  certificationsViewport.addEventListener('mouseleave', dragEnd);
  
  // Touch events for mobile
  certificationsViewport.addEventListener('touchstart', dragStart);
  certificationsViewport.addEventListener('touchmove', drag);
  certificationsViewport.addEventListener('touchend', dragEnd);
  
  // Prevent context menu
  certificationsViewport.addEventListener('contextmenu', (e) => {
    e.preventDefault();
  });
  
  function dragStart(e) {
    if (e.type === 'touchstart') {
      startPosition = e.touches[0].clientX;
    } else {
      startPosition = e.clientX;
      certificationsViewport.style.cursor = 'grabbing';
    }
    
    isDragging = true;
    animationID = requestAnimationFrame(animation);
    certificationsScroller.style.transition = 'none';
  }
  
  function drag(e) {
    if (!isDragging) return;
    
    let currentPositionX = 0;
    if (e.type === 'touchmove') {
      currentPositionX = e.touches[0].clientX;
    } else {
      currentPositionX = e.clientX;
    }
    
    const currentDrag = currentPositionX - startPosition;
    currentTranslate = prevTranslate + currentDrag;
  }
  
  function dragEnd() {
    isDragging = false;
    cancelAnimationFrame(animationID);
    certificationsViewport.style.cursor = 'grab';
    
    const movedBy = currentTranslate - prevTranslate;
    
    if (movedBy < -100 && currentPosition < maxPosition) {
      // Swipe left - go to next position
      currentPosition += 1;
    } else if (movedBy > 100 && currentPosition > 0) {
      // Swipe right - go to previous position
      currentPosition -= 1;
    }
    
    slideToPosition(currentPosition);
    certificationsScroller.style.transition = 'transform 0.5s cubic-bezier(0.23, 1, 0.32, 1)';
    prevTranslate = currentPosition * -cardWidth;
    currentTranslate = prevTranslate;
  }
  
  function animation() {
    certificationsScroller.style.transform = `translateX(${currentTranslate}px)`;
    if (isDragging) {
      requestAnimationFrame(animation);
    }
  }
  
  // Handle window resize
  window.addEventListener('resize', () => {
    const newViewportWidth = certificationsViewport.offsetWidth;
    maxPosition = Math.ceil((cardWidth * totalCards - newViewportWidth) / cardWidth);
    
    // Recreate indicators
    certificationsIndicatorsContainer.innerHTML = '';
    for (let i = 0; i <= maxPosition; i++) {
      const indicator = document.createElement('div');
      indicator.classList.add('cert-indicator');
      if (i === currentPosition) indicator.classList.add('active');
      indicator.addEventListener('click', () => {
        slideToPosition(i);
      });
      certificationsIndicatorsContainer.appendChild(indicator);
    }
    
    // Adjust current position if it's now beyond max position
    if (currentPosition > maxPosition) {
      currentPosition = maxPosition;
    }
    
    slideToPosition(currentPosition);
  });
  
  // project and certificaion swipe suggestion js 
  updateIndicators();
});

const swipeHint = document.querySelector('.swipe-hint');
let hasSwiped = false;

document.addEventListener('touchstart', function(e) {
    hasSwiped = true;
    if (hasSwiped) {
        swipeHint.style.display = 'none';
    }
});
// cv button
// Show/hide floating button based on scroll position
window.addEventListener('scroll', function() {
    const header = document.querySelector('header');
    const body = document.body;
    const heroSection = document.getElementById('hero');
    
    if (heroSection) {
        const heroBottom = heroSection.offsetTop + heroSection.offsetHeight;
        
        if (window.scrollY > heroBottom - 100) {
            header.classList.add('scrolled');
            body.classList.add('scrolled');
        } else {
            header.classList.remove('scrolled');
            body.classList.remove('scrolled');
        }
    }
});



// academic section
// Animate academic scores when section is in view
gsap.utils.toArray('.summary-value').forEach(item => {
    gsap.fromTo(item, 
        { innerText: 0 },
        { 
            innerText: item.textContent,
            duration: 2,
            snap: { innerText: 0.1 },
            scrollTrigger: {
                trigger: item,
                start: 'top 80%',
                toggleActions: 'play none none reverse'
            }
        }
    );
});

// Animate table rows on scroll
gsap.utils.toArray('.table-row').forEach((row, i) => {
    gsap.fromTo(row, 
        { opacity: 0, x: -50 },
        { 
            opacity: 1, 
            x: 0, 
            duration: 0.5, 
            delay: i * 0.1,
            scrollTrigger: {
                trigger: row,
                start: 'top 90%',
                toggleActions: 'play none none reverse'
            }
        }
    );
});

/* ===== AI Chatbot Widget ===== */
document.addEventListener('DOMContentLoaded', function () {
    const AUTO_OPEN_POPUP = true;      // set false to only show the greeting bubble
    const GREETING_DELAY = 2500;       // ms after page load
    const AUTO_OPEN_DELAY = 9000;      // ms after page load (desktop only)

    const toggle = document.getElementById('chatbot-toggle');
    const win = document.getElementById('chatbot-window');
    const closeBtn = document.getElementById('chatbot-close');
    const frame = document.getElementById('chatbot-frame');
    const loading = document.getElementById('chatbot-loading');
    const navLink = document.getElementById('nav-chat-link');
    const greeting = document.getElementById('chatbot-greeting');
    const greetingText = document.getElementById('greeting-text');
    const greetingClose = document.getElementById('greeting-close');
    if (!toggle || !win || !frame) return;

    let loaded = false;
    let userInteracted = false;
    let typeTimer = null;

    function seenThisSession() {
        try { return sessionStorage.getItem('chatbotGreeted') === '1'; } catch (e) { return false; }
    }
    function markSeen() {
        try { sessionStorage.setItem('chatbotGreeted', '1'); } catch (e) {}
    }

    function hideGreeting() {
        greeting.classList.remove('show');
        clearInterval(typeTimer);
    }

    function openChat() {
        userInteracted = true;
        hideGreeting();
        if (!loaded) { frame.src = frame.dataset.src; loaded = true; }
        win.classList.add('open');
        toggle.classList.add('open');
        toggle.setAttribute('aria-expanded', 'true');
        win.setAttribute('aria-hidden', 'false');
    }

    function closeChat() {
        win.classList.remove('open');
        toggle.classList.remove('open');
        toggle.setAttribute('aria-expanded', 'false');
        win.setAttribute('aria-hidden', 'true');
    }

    function showGreeting() {
        if (userInteracted || win.classList.contains('open')) return;
        const text = greetingText.dataset.text;
        greetingText.textContent = '';
        greetingText.classList.add('typing');
        greeting.classList.add('show');
        let i = 0;
        typeTimer = setInterval(function () {
            greetingText.textContent = text.slice(0, ++i);
            if (i >= text.length) {
                clearInterval(typeTimer);
                greetingText.classList.remove('typing');
            }
        }, 28);
    }

    frame.addEventListener('load', function () { if (loaded) loading.classList.add('hidden'); });
    toggle.addEventListener('click', function () { win.classList.contains('open') ? closeChat() : openChat(); });
    closeBtn.addEventListener('click', closeChat);
    greeting.addEventListener('click', openChat);
    greetingClose.addEventListener('click', function (e) { e.stopPropagation(); userInteracted = true; hideGreeting(); });
    if (navLink) navLink.addEventListener('click', function (e) { e.preventDefault(); openChat(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeChat(); });

    // Warm up the Render free-tier server so the first chat is fast
    fetch(frame.dataset.src, { mode: 'no-cors' }).catch(function () {});

    // Greeting on first visit of the session
    if (!seenThisSession()) {
        setTimeout(showGreeting, GREETING_DELAY);
        // Auto-open the popup on desktop only (full-screen popup would be intrusive on phones)
        if (AUTO_OPEN_POPUP && window.innerWidth > 768) {
            setTimeout(function () { if (!userInteracted) openChat(); }, AUTO_OPEN_DELAY);
        }
        markSeen();
    }
});


/* ===== Journey v3: rocket progress, chapter HUD, 3D tilt ===== */
document.addEventListener('DOMContentLoaded', function () {
    const section = document.getElementById('journey');
    if (!section) return;
    const timeline = section.querySelector('.timeline');
    const items = Array.from(timeline.querySelectorAll('.timeline-item'));
    if (!items.length) return;

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    section.classList.add('js-journey');

    const progress = document.createElement('div');
    progress.className = 'timeline-progress';
    const rocket = document.createElement('div');
    rocket.className = 'timeline-rocket';
    rocket.innerHTML = '<i class="fas fa-rocket"></i>';
    timeline.appendChild(progress);
    timeline.appendChild(rocket);

    const hudNum = document.getElementById('hud-num');
    const hudTitle = document.getElementById('hud-title');
    const hudFill = document.getElementById('hud-fill');
    const titles = items.map(function (it) { return it.querySelector('h3').textContent; });
    let ticking = false;

    function update() {
        ticking = false;
        const rect = timeline.getBoundingClientRect();
        const focus = window.innerHeight * 0.55;
        const h = Math.max(0, Math.min(rect.height, focus - rect.top));
        progress.style.height = h + 'px';
        rocket.style.top = h + 'px';

        let reached = 0;
        items.forEach(function (item) {
            const nr = item.querySelector('.timeline-node').getBoundingClientRect();
            const on = nr.top + nr.height / 2 <= focus;
            item.classList.toggle('reached', on);
            if (on) reached++;
        });

        const cur = Math.max(1, reached);
        if (hudNum) hudNum.textContent = String(cur).padStart(2, '0');
        if (hudTitle) hudTitle.textContent = titles[cur - 1];
        if (hudFill) hudFill.style.width = (rect.height ? (h / rect.height) * 100 : 0) + '%';
        rocket.classList.toggle('done', h >= rect.height - 1);
    }

    function requestUpdate() {
        if (!ticking) { ticking = true; requestAnimationFrame(update); }
    }
    window.addEventListener('scroll', requestUpdate, { passive: true });
    window.addEventListener('resize', requestUpdate);
    update();

    // 3D tilt + cursor glow on cards (mouse devices only)
    if (!reduceMotion && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
        section.querySelectorAll('.timeline-content').forEach(function (card) {
            card.addEventListener('mousemove', function (e) {
                const r = card.getBoundingClientRect();
                const px = (e.clientX - r.left) / r.width;
                const py = (e.clientY - r.top) / r.height;
                card.style.setProperty('--ry', ((px - 0.5) * 10).toFixed(2) + 'deg');
                card.style.setProperty('--rx', ((0.5 - py) * 8).toFixed(2) + 'deg');
                card.style.setProperty('--gx', (px * 100).toFixed(1) + '%');
                card.style.setProperty('--gy', (py * 100).toFixed(1) + '%');
            });
            card.addEventListener('mouseleave', function () {
                card.style.setProperty('--rx', '0deg');
                card.style.setProperty('--ry', '0deg');
                card.style.setProperty('--gx', '50%');
                card.style.setProperty('--gy', '0%');
            });
        });
    }
});
