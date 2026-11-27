
/**
<ranges-input>

A horizontal multi-handle range input built from four superimposed
`<input type="range">` controls sharing a single CSS Grid track cell, with
scaling, steps, ticks, unit parsing and formatted output display.

<ranges-input name="gainrange" min="-48dB" max="0dB" ticks="-∞dB -48dB -36dB -24dB -12dB 0dB" law="log-60dB" display="dB" value="-36dB -24dB -12dB -3dB">
    Gain range
</ranges-input>


## Import

Import and register the `<ranges-input>` custom element, upgrading any
instances already in the DOM:

```js
import RangesInput from './module.js';
```
**/

import clamp           from 'fn/clamp.js';
import nothing         from 'fn/nothing.js';
import Signal          from 'fn/signal.js';
import create          from 'dom/create.js';
import element, { getInternals } from 'dom/element.js';
import events          from 'dom/events.js';
import { trigger }     from 'dom/trigger.js';
import parseValue      from '../modules/parse-value.js';
import parseTicks      from '../modules/parse-ticks.js';
import parseDisplay    from '../modules/parse-display.js';
import { getScale }    from '../modules/law.js';
import { createSteps } from '../modules/step.js';
import { generateTicks } from '../modules/ticks.js';
import { assignNormal }  from '../modules/data.js';
import { toKeyValue }  from '../modules/key.js';
import properties      from '../modules/properties.js';


const assign        = Object.assign;
const HANDLE_COUNT  = 4;
const DEFAULT_RATIOS = [0, 0.25, 0.75, 1];


// Retrieve the mutable :host rule from the element's inline shadow <style>
function getHostStyle(style) {
    return style.sheet.cssRules[0].style;
}

// Parse a string or array into up to HANDLE_COUNT numeric values (or null if empty)
function parseValues(raw) {
    if (raw === null || raw === undefined || raw === '') return null;

    const list = Array.isArray(raw) ?
        raw.map((v) => typeof v === 'number' ? v : parseValue(String(v))) :
        String(raw).trim().split(/[\s,]+/).filter(Boolean).map(parseValue) ;

    if (!list.length) return null;

    // Pad shorter lists by repeating the last value, or truncate to HANDLE_COUNT
    const out = [];
    for (let i = 0; i < HANDLE_COUNT; i++) {
        out.push(list[Math.min(i, list.length - 1)]);
    }
    return out;
}

// Format a single value with the active display formatter into { value, unit }
function formatValue(display, value) {
    const res = display(value);
    if (res && typeof res === 'object') {
        return { value: String(res.value ?? ''), unit: String(res.unit ?? '') };
    }
    const str = String(res ?? '');
    return {
        value: str.replace(/[^\d]*$/, ''),
        unit:  /[^\d]*$/.exec(str)[0]
    };
}

// Find the handle index whose normalised position is closest to `targetNormal`
function nearestHandleIndex(normals, targetNormal) {
    let bestIdx  = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < normals.length; i++) {
        const diff = Math.abs(normals[i] - targetNormal);
        // On stacked-handle ties, pick the upper handle when clicking right and lower when clicking left
        if (diff < bestDiff || (diff === bestDiff && targetNormal > normals[i])) {
            bestDiff = diff;
            bestIdx  = i;
        }
    }
    return bestIdx;
}

// Clamp handle `idx` so it cannot cross its previous or next neighbour (or [min, max])
function clampHandleValue(values, idx, min, max, value) {
    const lo = idx > 0 ? values[idx - 1] : min;
    const hi = idx < values.length - 1 ? values[idx + 1] : max;
    return clamp(lo, hi, value);
}


/*
Lifecycle
*/

export default element('<ranges-input>', {
    focusable: true,

    shadow: `
        <style>:host {}</style>
        <link rel="stylesheet" href="${ window.rangesInputStylesheet || import.meta.url.replace(/module\.js$/, 'shadow.css') }"/>
    `,

    construct: function(shadow, internals) {
        // DOM: label, 4 superimposed range inputs in an inputs array, output, and tick marker
        const style  = shadow.querySelector('style');
        const label  = create('label', { part: 'label', for: 'input-0', html: '<slot></slot>' });
        const inputs = [];
        for (let i = 0; i < HANDLE_COUNT; i++) {
            inputs.push(create('input', {
                part:     `input input-${ i }`,
                type:     'range',
                id:       `input-${ i }`,
                name:     'unit-value',
                min:      '0',
                max:      '1',
                step:     'any',
                tabindex: '0'
            }));
        }
        const text    = document.createTextNode('');
        const abbr    = create('abbr');
        const output  = create('output', { children: [text, abbr], part: 'output' });
        const marker  = document.createTextNode('');
        const buttons = [];

        shadow.append(label, ...inputs, output, marker);

        // Attribute/property state signals matching ../modules/properties.js names
        const $display    = Signal.of(parseDisplay(''));
        const $law        = Signal.of(getScale('linear'));
        const $step       = Signal.of('any');
        const $ticks      = Signal.of(null);
        const $min        = Signal.of(0);
        const $max        = Signal.of(1);
        const $valuesAttr = Signal.of(null);

        // Compute the 4 clamped values (defaulting to evenly spaced handles across min..max)
        const $values = Signal.from(() => {
            const { value: min }  = $min;
            const { value: max }  = $max;
            const { value: law }  = $law;
            const { value: attr } = $valuesAttr;
            if (!attr) {
                return DEFAULT_RATIOS.map((r) => law.denormalise(min, max, r));
            }
            return attr.map((v) => clamp(min, max, v));
        });

        // Compute the 4 normalised [0..1] handle positions
        const $normals = Signal.from(() => {
            const { value: law }    = $law;
            const { value: min }    = $min;
            const { value: max }    = $max;
            const { value: values } = $values;
            return values.map((v) => clamp(0, 1, law.normalise(min, max, v)));
        });

        // Compute ticks filtered to [min, max] with normalised positions attached
        const $ticklist = Signal.from(() => {
            const { value: law }   = $law;
            const { value: ticks } = $ticks;
            const { value: min }   = $min;
            const { value: max }   = $max;
            return (ticks ?
                ticks.length ? ticks :
                generateTicks('', min, max) :
            nothing)
            .filter((tick) => tick.value >= min && tick.value <= max)
            .map((tick) => assignNormal(tick, law, min, max, tick.value));
        });

        // Compute optional step stops for keyboard stepping
        const $steps = Signal.from(() => {
            const { value: step } = $step;
            if (!step || step === 'any') return;
            if (step === 'ticks') return $ticklist.value;

            const { value: law } = $law;
            const { value: min } = $min;
            const { value: max } = $max;

            return /\s|,/.test(step) ?
                parseTicks(step)
                .filter((s) => s.value >= min && s.value <= max)
                .map((s) => assignNormal(s, law, min, max, s.value)) :
                createSteps(min, max, parseValue(step))
                .map((s) => assignNormal(s, law, min, max, s.value));
        });

        assign(internals, {
            style, buttons, inputs, abbr, text, marker,
            $display, $min, $max, $normals, $law, $step, $steps, $ticks, $ticklist, $valuesAttr, $values
        });

        // Track pointer on ticks and snap the nearest handle to the clicked tick value
        events({ type: 'pointerdown', select: '[name="value"]' }, shadow)
        .each((e) => {
            const { value: min }    = $min;
            const { value: max }    = $max;
            const { value: values } = $values;
            const val    = parseFloat(e.target.value);
            const normal = $law.value.normalise(min, max, val);
            const idx    = nearestHandleIndex($normals.value, normal);
            const next   = values.slice();
            next[idx]    = clampHandleValue(values, idx, min, max, val);
            $valuesAttr.value = next;
            trigger('input', this);
        });

        // Track native range input events from any of the 4 superimposed inputs
        events('input', shadow)
        .each((e) => {
            const idx = inputs.indexOf(e.target);
            if (idx === -1) return;
            const { value: min }    = $min;
            const { value: max }    = $max;
            const { value: law }    = $law;
            const { value: values } = $values;
            const normal = parseFloat(e.target.value);
            const raw    = law.denormalise(min, max, normal);
            const value  = clampHandleValue(values, idx, min, max, raw);

            // Prevent the native thumb from visually crossing a neighbouring handle mid-drag
            if (value !== raw) {
                e.target.value = clamp(0, 1, law.normalise(min, max, value));
            }

            const next = values.slice();
            next[idx]  = value;
            $valuesAttr.value = next;
        });

        // Support up/down arrow keys when a handle inside this element has focus
        events('keydown', this)
        .filter(() => document.activeElement === this || this.contains(document.activeElement))
        .each((e) => {
            const active  = shadow.activeElement;
            const idx     = inputs.indexOf(active);
            const target  = idx === -1 ? 0 : idx;
            const { value: min }    = $min;
            const { value: max }    = $max;
            const { value: values } = $values;
            const nextVal = toKeyValue(e, $law.value, min, max, $steps.value, $normals.value[target]);
            if (nextVal === undefined) return;
            const next   = values.slice();
            next[target] = clampHandleValue(values, target, min, max, nextVal);
            $valuesAttr.value = next;
            trigger('input', this);
        });
    },

    connect: function(shadow, internals) {
        const style = getHostStyle(internals.style);
        const { text, abbr, inputs, buttons, marker, $display, $law, $min, $max, $values, $normals, $ticklist } = internals;

        return [
            // Sync space-separated form value for native form submission
            Signal.tick(() => internals.setFormValue($values.value.join(' '))),

            // Render normal 0 reference for CSS track styling
            Signal.frame(() => {
                const { value: law } = $law;
                const { value: min } = $min;
                const { value: max } = $max;
                style.setProperty('--normal-zero', law.normalise(min, max, 0));
            }),

            // Render all 4 normalised CSS variables and sync each internal range input
            Signal.frame(() => {
                const normals = $normals.value;
                const focused = shadow.activeElement;
                for (let i = 0; i < inputs.length; i++) {
                    const normal = normals[i];
                    style.setProperty(`--normal-${ i }`, normal);
                    // Reverse z-order at the upper wall so stacked handles at max can still drag left
                    inputs[i].style.zIndex = normal >= 1 ? HANDLE_COUNT - i : i + 1;
                    if (focused !== inputs[i]) inputs[i].value = normal;
                }
            }),

            // Render tick mark buttons along the shared track
            Signal.frame(() => {
                const ticks = $ticklist.value;
                buttons.forEach((node) => node.remove());
                buttons.length = 0;

                let n = -1, tick;
                while (tick = ticks[++n]) buttons.push(create('button', {
                    type:  'button',
                    part:  'tick',
                    name:  'value',
                    value: tick.value,
                    style: '--normal-value: ' + tick.normal + ';',
                    text:  tick.label
                }));

                marker.after.apply(marker, buttons);
            }),

            // Render formatted output values and shared unit suffix
            Signal.frame(() => {
                const { value: display } = $display;
                const { value: values }  = $values;
                const formatted = values.map((v) => formatValue(display, v));
                const sharedUnit = formatted.every((f) => f.unit === formatted[0].unit) ?
                    formatted[0].unit :
                    '' ;
                text.textContent = sharedUnit ?
                    formatted.map((f) => f.value).join(' / ') :
                    formatted.map((f) => f.value + f.unit).join(' / ') ;
                abbr.textContent = sharedUnit;
            })
        ];
    }
}, assign({
    /**
    value=""
    Space- or comma-separated initial values for the 4 range handles.
    **/

    /**
    .value
    Array of 4 current numeric values for the range handles.
    **/

    value: {
        attribute: function(value) {
            this.value = value;
        },

        get: function() {
            const { $values } = getInternals(this);
            return $values.value;
        },

        set: function(value) {
            const { $valuesAttr } = getInternals(this);
            $valuesAttr.value = parseValues(value);
        },

        enumerable: true
    }
}, properties), 'stephen.band/form-elements/');
