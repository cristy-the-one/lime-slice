//! Pressure-advance calibration tower. Each band holds one K value and prints
//! a slow frame plus a slow-fast-slow line so the transition exercises PA.

use serde::{Deserialize, Serialize};

use crate::strategy::{fan_pwm, PrinterProfile};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PaFirmware {
    Klipper,
    Marlin,
}

impl PaFirmware {
    pub fn parse(name: &str) -> Result<Self, String> {
        match name.trim().to_ascii_lowercase().as_str() {
            "klipper" | "pa" => Ok(PaFirmware::Klipper),
            "marlin" | "la" | "linear" => Ok(PaFirmware::Marlin),
            other => Err(format!("unknown firmware '{other}' (use klipper or marlin)")),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            PaFirmware::Klipper => "klipper",
            PaFirmware::Marlin => "marlin",
        }
    }
}

/// One kind of tower: what it takes with its defaults, what it answers, and its request as the app sends it. `$value` is
/// what each band changes. The pressure-advance tower takes more and is written out below.
macro_rules! tower {
    ($(#[$doc:meta])* $calib:ident, $band:ident { $value:ident }, $output:ident, $request:ident,
     $from_request:ident => $build:ident, start $start:literal, end $end:literal, step $step:literal, speed $speed:literal) => {
        $(#[$doc])*
        #[derive(Clone, Debug)]
        pub struct $calib {
            pub start: f64,
            pub end: f64,
            pub step: f64,
            pub layer_height: f64,
            pub line_width: f64,
            pub band_height: f64,
            pub speed_mm_s: f64,
            pub profile: PrinterProfile,
        }

        impl Default for $calib {
            fn default() -> Self {
                Self {
                    start: $start,
                    end: $end,
                    step: $step,
                    layer_height: 0.2,
                    line_width: 0.45,
                    band_height: 5.0,
                    speed_mm_s: $speed,
                    profile: PrinterProfile::default(),
                }
            }
        }

        #[derive(Clone, Debug, PartialEq, Serialize)]
        #[serde(rename_all = "camelCase")]
        pub struct $band {
            pub index: usize,
            pub $value: f64,
            pub z0: f64,
            pub z1: f64,
        }

        #[derive(Clone, Debug, Serialize)]
        #[serde(rename_all = "camelCase")]
        pub struct $output {
            pub gcode: String,
            pub bands: Vec<$band>,
            pub final_e: f64,
            pub speed_mm_s: f64,
        }

        /// What is left out takes the tower's own default.
        #[derive(Clone, Debug, Deserialize)]
        #[serde(rename_all = "camelCase")]
        pub struct $request {
            pub start: f64,
            pub end: f64,
            pub step: f64,
            pub layer_height: Option<f64>,
            pub band_height: Option<f64>,
            pub speed_mm_s: Option<f64>,
            pub printer: Option<PrinterProfile>,
        }

        pub fn $from_request(req: &$request) -> Result<$output, String> {
            let own = $calib::default();
            $build(&$calib {
                start: req.start,
                end: req.end,
                step: req.step,
                layer_height: req.layer_height.unwrap_or(own.layer_height),
                band_height: req.band_height.unwrap_or(own.band_height),
                speed_mm_s: req.speed_mm_s.unwrap_or(own.speed_mm_s),
                profile: req.printer.clone().unwrap_or_default(),
                ..own
            })
        }

        impl $output {
            fn of(printed: Printed, speed_mm_s: f64) -> Self {
                let bands = printed.bands.iter();
                Self {
                    bands: bands.map(|&Band { index, value, z0, z1 }| $band { index, $value: value, z0, z1 }).collect(),
                    gcode: printed.gcode,
                    final_e: printed.e,
                    speed_mm_s,
                }
            }
        }
    };
}

#[derive(Clone, Debug)]
pub struct PaCalib {
    pub firmware: PaFirmware,
    pub start: f64,
    pub end: f64,
    pub step: f64,
    pub layer_height: f64,
    pub line_width: f64,
    pub band_height: f64,
    pub slow_mm_s: f64,
    pub fast_mm_s: f64,
    pub accel: f64,
    pub profile: PrinterProfile,
}

impl Default for PaCalib {
    fn default() -> Self {
        Self {
            firmware: PaFirmware::Klipper,
            start: 0.0,
            end: 0.08,
            step: 0.01,
            layer_height: 0.2,
            line_width: 0.45,
            band_height: 2.0,
            slow_mm_s: 40.0,
            fast_mm_s: 200.0,
            accel: 3000.0,
            profile: PrinterProfile::default(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaBand {
    pub index: usize,
    pub k: f64,
    pub z0: f64,
    pub z1: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaCalibOutput {
    pub gcode: String,
    pub bands: Vec<PaBand>,
    pub final_e: f64,
    pub slow_mm_s: f64,
    pub fast_mm_s: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaCalibRequest {
    pub firmware: String,
    pub start: f64,
    pub end: f64,
    pub step: f64,
    pub layer_height: Option<f64>,
    pub band_height: Option<f64>,
    pub slow_mm_s: Option<f64>,
    pub fast_mm_s: Option<f64>,
    pub accel: Option<f64>,
    pub printer: Option<PrinterProfile>,
}

pub fn pressure_advance_from_request(req: &PaCalibRequest) -> Result<PaCalibOutput, String> {
    let own = PaCalib::default();
    pressure_advance_tower(&PaCalib {
        firmware: PaFirmware::parse(&req.firmware)?,
        start: req.start,
        end: req.end,
        step: req.step,
        layer_height: req.layer_height.unwrap_or(own.layer_height),
        band_height: req.band_height.unwrap_or(own.band_height),
        slow_mm_s: req.slow_mm_s.unwrap_or(own.slow_mm_s),
        fast_mm_s: req.fast_mm_s.unwrap_or(own.fast_mm_s),
        accel: req.accel.unwrap_or(own.accel),
        profile: req.printer.clone().unwrap_or_default(),
        ..own
    })
}

/// The tower `kind` names (pa, flow, temp or retract), from a request's JSON to its answer's: what the app, the MCP
/// server and the browser build each send.
pub fn calibration_json(kind: &str, body: &str) -> Result<String, String> {
    fn answer<Q: serde::de::DeserializeOwned, A: Serialize>(body: &str, run: impl Fn(&Q) -> Result<A, String>) -> Result<String, String> {
        let req = serde_json::from_str(body).map_err(|e| e.to_string())?;
        serde_json::to_string(&run(&req)?).map_err(|e| e.to_string())
    }
    match kind {
        "pa" => answer(body, pressure_advance_from_request),
        "flow" => answer(body, flow_from_request),
        "temp" => answer(body, temperature_from_request),
        "retract" => answer(body, retract_from_request),
        _ => Err("kind is pa, flow, temp, or retract.".into()),
    }
}

/// `start` to `end` by `step`, at most `most` of them, each made round by `tidy`, which may refuse one.
fn steps(what: &str, start: f64, end: f64, step: f64, most: usize, tidy: impl Fn(f64) -> Result<f64, String>) -> Result<Vec<f64>, String> {
    if end + 1e-9 < start {
        return Err(format!("{what} end is below the start"));
    }
    let mut out = Vec::new();
    let mut value = start;
    while out.len() < most && value <= end + step * 0.25 {
        out.push(tidy(value)?);
        value += step;
    }
    if out.is_empty() {
        return Err(format!("{what} range produced no bands"));
    }
    Ok(out)
}

fn all_finite(what: &str, numbers: [f64; 3]) -> Result<(), String> {
    if numbers.iter().all(|n| n.is_finite()) {
        return Ok(());
    }
    Err(format!("{what} start, end, and step must be finite"))
}

/// The bead every tower is printed with, and how many layers a band has.
struct Bead {
    layer_h: f64,
    width: f64,
    layers_per: usize,
    /// The speed the printer can melt filament for at this bead, mm/s.
    cap: f64,
}

impl Bead {
    fn new(layer_height: f64, line_width: f64, band_height: f64, profile: &PrinterProfile) -> Self {
        let layer_h = layer_height.clamp(0.08, 0.4);
        let width = line_width.clamp(0.2, 1.0);
        let most = profile.max_volumetric_mm3_s;
        Self {
            layer_h,
            width,
            layers_per: (band_height.max(layer_h) / layer_h).round().max(1.0) as usize,
            cap: if most.is_finite() && most > 0.0 { most / (width * layer_h).max(1e-6) } else { 500.0 },
        }
    }

    /// `asked`, or what the printer can do: one that cannot reach 10 mm/s at this bead prints at its cap.
    fn speed(&self, asked: f64) -> f64 {
        asked.clamp(self.cap.min(10.0), self.cap)
    }
}

/// One band of a tower: its value, and the height it is printed at.
struct Band {
    index: usize,
    value: f64,
    z0: f64,
    z1: f64,
}

struct Printed {
    gcode: String,
    bands: Vec<Band>,
    e: f64,
}

/// What sets one kind of tower apart from another in its G-code.
struct Marks<'a> {
    /// Its name in the comments: `FLOW` for `; FLOW_BAND`.
    tag: &'a str,
    /// The comments before the legend.
    head: String,
    nozzle: f64,
    /// Commands after homing.
    after_home: String,
    /// A band's value: `flow=0.950`.
    value: &'a dyn Fn(f64) -> String,
    /// Said before the value on each layer's line.
    layer: &'a str,
}

/// The tower: heat and home, then for each value `begin` and `layer` on every layer of its band, then park.
fn print_tower(
    bead: &Bead,
    profile: &PrinterProfile,
    values: &[f64],
    marks: &Marks,
    begin: impl Fn(&mut Pen, &Band),
    layer: impl Fn(&mut Pen, &Band),
) -> Printed {
    let Marks { tag, head, nozzle, after_home, value: said, layer: layer_note } = marks;
    let layer_h = bead.layer_h;
    let mut out = head.clone();
    out.push_str(&format!("; {tag}_LEGEND\n"));
    let mut bands = Vec::new();
    for (index, &value) in values.iter().enumerate() {
        let z0 = (index * bead.layers_per) as f64 * layer_h + layer_h;
        let z1 = ((index + 1) * bead.layers_per) as f64 * layer_h;
        out.push_str(&format!("; {tag}_BAND index={index} {} z0={z0:.3} z1={z1:.3}\n", said(value)));
        bands.push(Band { index, value, z0, z1 });
    }
    let bed = profile.bed_temp;
    out.push_str(&format!("M140 S{bed:.0}\nM104 S{nozzle:.0}\n"));
    out.push_str(&format!("M190 S{bed:.0}\nM109 S{nozzle:.0}\n"));
    out.push_str("G21\nG90\nM82\nG28\nG92 E0\n");
    out.push_str(after_home);
    let mut pen = Pen {
        out: &mut out,
        e: 0.0,
        x: 0.0,
        y: 0.0,
        known: false,
        width: bead.width,
        height: layer_h,
        fil: std::f64::consts::PI * (profile.filament_diameter * 0.5).powi(2),
        flow: 1.0,
        fan: profile.fan_percent.map_or(255, fan_pwm),
        fan_off: profile.fan_off_layers.map(|n| n as usize),
    };
    for band in &bands {
        let said = said(band.value);
        pen.out.push_str(&format!("; {tag}_BAND_START index={} {said} z0={:.3} z1={:.3}\n", band.index, band.z0, band.z1));
        begin(&mut pen, band);
        let first = ((band.z0 / layer_h).round() as usize).saturating_sub(1);
        let last = (band.z1 / layer_h).round() as usize;
        for n in first..last {
            let z = (n as f64 + 1.0) * layer_h;
            pen.out.push_str(&format!(";LAYER:{n} Z:{z:.3} H:{layer_h:.3} {layer_note}{said}\n"));
            pen.out.push_str(&format!("G1 Z{z:.3} F7200\n"));
            pen.layer_fan(n);
            layer(&mut pen, band);
        }
    }
    let e = pen.e;
    let parked = e - 1.0;
    let z_park = bands.last().map_or(0.0, |band| band.z1) + 10.0;
    out.push_str(&format!("G1 E{parked:.5} F1800\n"));
    out.push_str(&format!("G1 Z{z_park:.3} F600\n"));
    out.push_str(&format!("; FILAMENT_E:{e:.3}\n"));
    out.push_str("M106 S0\nM104 S0\nM140 S0\nM84\n");
    Printed { gcode: out, bands, e }
}

pub fn pressure_advance_tower(opts: &PaCalib) -> Result<PaCalibOutput, String> {
    if opts.step <= 1e-6 {
        return Err("PA step must be positive".into());
    }
    let ks = steps("PA", opts.start, opts.end, opts.step, 80, |k| Ok((k * 1.0e6).round() / 1.0e6))?;
    let bead = Bead::new(opts.layer_height, opts.line_width, opts.band_height, &opts.profile);
    let (layer_h, width) = (bead.layer_h, bead.width);
    let slow = bead.speed(opts.slow_mm_s);
    let fast = opts.fast_mm_s.max(slow + 5.0).min(bead.cap.max(slow + 5.0));
    let accel = opts.accel.clamp(100.0, 20000.0);
    let marks = Marks {
        tag: "PA",
        head: format!(
            "; generated by Lime Slice — pressure advance calibration\n; PA_CALIBRATION firmware={}\n; slow {slow:.1} mm/s  fast {fast:.1} mm/s  accel {accel:.0}  layer {layer_h:.3}  width {width:.3}\n",
            opts.firmware.as_str()
        ),
        nozzle: opts.profile.nozzle_temp,
        after_home: format!("M204 S{accel:.0}\n"),
        value: &|k| format!("k={k:.4}"),
        layer: "pa ",
    };
    let begin = |pen: &mut Pen, band: &Band| {
        pen.out.push_str(&match opts.firmware {
            PaFirmware::Klipper => format!("SET_PRESSURE_ADVANCE ADVANCE={:.4}\n", band.value),
            PaFirmware::Marlin => format!("M900 K{:.4}\n", band.value),
        });
    };
    let printed = print_tower(&bead, &opts.profile, &ks, &marks, begin, |pen, _| {
        let (x0, y0) = (20.0, 20.0);
        pen.comment("TYPE:PA_SLOW");
        pen.travel(x0, y0, slow);
        pen.frame(50.0, 6.0, slow);
        let y = y0 + 3.0;
        pen.comment("TYPE:PA_SLOW");
        pen.travel(x0, y, slow);
        pen.extrude(x0 + 8.0, y, slow);
        pen.comment("TYPE:PA_FAST");
        pen.extrude(x0 + 38.0, y, fast);
        pen.comment("TYPE:PA_SLOW");
        pen.extrude(x0 + 46.0, y, slow);
    });
    Ok(PaCalibOutput {
        bands: printed.bands.iter().map(|&Band { index, value: k, z0, z1 }| PaBand { index, k, z0, z1 }).collect(),
        gcode: printed.gcode,
        final_e: printed.e,
        slow_mm_s: slow,
        fast_mm_s: fast,
    })
}

tower! {
    /// Flow-multiplier tower. Each band is one hollow single wall at one
    /// multiplier. Extrusion length is scaled by that multiplier. `M221` is not
    /// sent, so a firmware flow override cannot stack on top.
    FlowCalib, FlowBand { flow }, FlowCalibOutput, FlowCalibRequest, flow_from_request => flow_tower,
    start 0.9, end 1.1, step 0.05, speed 40.0
}

pub fn flow_tower(opts: &FlowCalib) -> Result<FlowCalibOutput, String> {
    all_finite("flow", [opts.start, opts.end, opts.step])?;
    if opts.step <= 1e-6 {
        return Err("flow step must be positive".into());
    }
    let flows = steps("flow", opts.start, opts.end, opts.step, 40, |flow| {
        let value = (flow * 1000.0).round() / 1000.0;
        if (0.5..=1.5).contains(&value) { Ok(value) } else { Err(format!("flow {value} must be from 0.5 to 1.5")) }
    })?;
    let bead = Bead::new(opts.layer_height, opts.line_width, opts.band_height, &opts.profile);
    let speed = bead.speed(opts.speed_mm_s);
    let marks = Marks {
        tag: "FLOW",
        head: format!(
            "; generated by Lime Slice — flow calibration\n; FLOW_CALIBRATION\n; speed {speed:.1} mm/s  layer {:.3}  width {:.3}\n",
            bead.layer_h, bead.width
        ),
        nozzle: opts.profile.nozzle_temp,
        after_home: String::new(),
        value: &|flow| format!("flow={flow:.3}"),
        layer: "",
    };
    let printed = print_tower(&bead, &opts.profile, &flows, &marks, |pen, band| pen.flow = band.value, |pen, _| {
        pen.comment("TYPE:FLOW_WALL");
        pen.travel(20.0, 20.0, speed);
        pen.frame(30.0, 30.0, speed);
    });
    Ok(FlowCalibOutput::of(printed, speed))
}

tower! {
    /// Nozzle-temperature tower. Each band is one hollow single wall, and the
    /// nozzle waits at that band's temperature before the wall starts.
    TempCalib, TempBand { temp }, TempCalibOutput, TempCalibRequest, temperature_from_request => temperature_tower,
    start 190.0, end 230.0, step 5.0, speed 40.0
}

/// How far above the tower top the nozzle waits for a new band temperature.
const TEMP_WAIT_LIFT_MM: f64 = 5.0;

pub fn temperature_tower(opts: &TempCalib) -> Result<TempCalibOutput, String> {
    all_finite("temperature", [opts.start, opts.end, opts.step])?;
    if opts.step < 1.0 - 1e-9 {
        return Err("temperature step must be at least 1 °C".into());
    }
    let temps = steps("temperature", opts.start, opts.end, opts.step, 40, |t| {
        let temp = t.round();
        if (150.0..=320.0).contains(&temp) { Ok(temp) } else { Err(format!("temperature {temp} °C must be from 150 to 320")) }
    })?;
    let bead = Bead::new(opts.layer_height, opts.line_width, opts.band_height, &opts.profile);
    let speed = bead.speed(opts.speed_mm_s);
    let marks = Marks {
        tag: "TEMP",
        head: format!(
            "; generated by Lime Slice — temperature calibration\n; TEMP_CALIBRATION\n; speed {speed:.1} mm/s  layer {:.3}  width {:.3}\n",
            bead.layer_h, bead.width
        ),
        nozzle: temps[0],
        after_home: String::new(),
        value: &|temp| format!("temp={temp:.0}"),
        layer: "",
    };
    let (x0, y0) = (20.0, 20.0);
    let begin = |pen: &mut Pen, band: &Band| {
        // Wait clear of the tower, so the hot nozzle does not sit on
        // the top layer and ooze onto it while the temperature changes.
        if band.index > 0 {
            pen.filament(-1.0, 30.0);
            pen.out.push_str(&format!("G1 Z{:.3} F600\n", band.z0 + TEMP_WAIT_LIFT_MM));
            pen.travel(x0 - 10.0, y0 - 10.0, speed);
        }
        pen.out.push_str(&format!("M104 S{0:.0}\nM109 S{0:.0}\n", band.value));
        if band.index > 0 {
            pen.filament(1.0, 30.0);
        }
    };
    let printed = print_tower(&bead, &opts.profile, &temps, &marks, begin, |pen, _| {
        pen.comment("TYPE:TEMP_WALL");
        pen.travel(x0, y0, speed);
        pen.frame(30.0, 30.0, speed);
    });
    Ok(TempCalibOutput::of(printed, speed))
}

tower! {
    /// Two posts per layer. The travel between them retracts by that band's length.
    RetractCalib, RetractBand { length }, RetractCalibOutput, RetractCalibRequest, retract_from_request => retract_tower,
    start 0.2, end 1.2, step 0.2, speed 30.0
}

pub fn retract_tower(opts: &RetractCalib) -> Result<RetractCalibOutput, String> {
    all_finite("retract", [opts.start, opts.end, opts.step])?;
    if opts.step < 0.05 - 1e-9 {
        return Err("retract step must be at least 0.05 mm".into());
    }
    let retract_speed = opts.speed_mm_s;
    if !retract_speed.is_finite() || !(5.0..=80.0).contains(&retract_speed) {
        return Err(format!("retract speed {retract_speed} mm/s must be from 5 to 80"));
    }
    let lengths = steps("retract", opts.start, opts.end, opts.step, 40, |k| {
        let length = (k * 1000.0).round() / 1000.0;
        if (0.0..=5.0).contains(&length) { Ok(length) } else { Err(format!("retract length {length} mm must be from 0 to 5")) }
    })?;
    let bead = Bead::new(opts.layer_height, opts.line_width, opts.band_height, &opts.profile);
    let marks = Marks {
        tag: "RETRACT",
        head: format!(
            "; generated by Lime Slice — retraction calibration\n; RETRACT_CALIBRATION\n; retract speed {retract_speed:.0} mm/s  layer {:.3}  width {:.3}\n",
            bead.layer_h, bead.width
        ),
        nozzle: opts.profile.nozzle_temp,
        after_home: String::new(),
        value: &|length| format!("length={length:.3}"),
        layer: "",
    };
    let printed = print_tower(&bead, &opts.profile, &lengths, &marks, |_, _| {}, |pen, band| {
        pen.comment("TYPE:RETRACT_POST");
        for x in [20.0, 50.0] {
            pen.filament(-band.value, retract_speed);
            pen.travel(x, 20.0, 120.0);
            pen.filament(band.value, retract_speed);
            pen.frame(8.0, 8.0, 40.0);
        }
    });
    Ok(RetractCalibOutput::of(printed, retract_speed))
}

struct Pen<'a> {
    out: &'a mut String,
    e: f64,
    x: f64,
    y: f64,
    known: bool,
    width: f64,
    height: f64,
    fil: f64,
    flow: f64,
    /// The printer's part fan as PWM, full when it names none.
    fan: u8,
    /// Layers printed with the fan off. `None` ramps like a slice that names none.
    fan_off: Option<usize>,
}

impl Pen<'_> {
    fn comment(&mut self, text: &str) {
        self.out.push_str("; ");
        self.out.push_str(text);
        self.out.push('\n');
    }

    fn travel(&mut self, x: f64, y: f64, speed: f64) {
        let f = (speed * 60.0).round() as i32;
        self.out.push_str(&format!("G1 X{x:.3} Y{y:.3} F{f}\n"));
        self.x = x;
        self.y = y;
        self.known = true;
    }

    fn extrude(&mut self, x: f64, y: f64, speed: f64) {
        let len = if self.known {
            (x - self.x).hypot(y - self.y)
        } else {
            0.0
        };
        if len < 1e-6 {
            self.travel(x, y, speed);
            return;
        }
        self.e += len * self.width * self.height * self.flow / self.fil;
        let f = (speed * 60.0).round() as i32;
        self.out
            .push_str(&format!("G1 X{x:.3} Y{y:.3} E{:.5} F{f}\n", self.e));
        self.x = x;
        self.y = y;
        self.known = true;
    }

    /// A rectangle's outline, `w` by `d`, from its near left corner, where the pen is.
    fn frame(&mut self, w: f64, d: f64, speed: f64) {
        let (x, y) = (self.x, self.y);
        for (px, py) in [(x + w, y), (x + w, y + d), (x, y + d), (x, y)] {
            self.extrude(px, py, speed);
        }
    }

    /// The fan a slice runs. With no fan named: off on the first layer, half
    /// on the second, full from the third.
    fn layer_fan(&mut self, layer: usize) {
        let on = match self.fan_off {
            None if layer == 1 => {
                self.out.push_str("M106 S128\n");
                return;
            }
            None => layer == 2,
            Some(off) => layer == off,
        };
        if on {
            self.out.push_str(&format!("M106 S{}\n", self.fan));
        } else if layer == 0 {
            self.out.push_str("M106 S0\n");
        }
    }

    /// A pure filament move. Negative `delta` retracts.
    fn filament(&mut self, delta: f64, speed: f64) {
        if delta.abs() < 1e-9 {
            return;
        }
        self.e += delta;
        let f = (speed * 60.0).round() as i32;
        self.out.push_str(&format!("G1 E{:.5} F{f}\n", self.e));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ks(gcode: &str) -> Vec<f64> {
        gcode
            .lines()
            .filter_map(|l| l.strip_prefix("SET_PRESSURE_ADVANCE ADVANCE="))
            .filter_map(|v| v.parse().ok())
            .collect()
    }

    /// The command lines after `;LAYER:{n} `, up to the next layer.
    fn layer_lines(gcode: &str, n: usize) -> Vec<&str> {
        gcode
            .lines()
            .skip_while(|l| !l.starts_with(&format!(";LAYER:{n} ")))
            .skip(1)
            .take_while(|l| !l.starts_with(";LAYER:"))
            .collect()
    }

    #[test]
    fn a_tower_runs_the_printers_fan_when_it_names_one() {
        let calib = TempCalib {
            profile: PrinterProfile {
                fan_percent: Some(20),
                fan_off_layers: Some(3),
                ..PrinterProfile::default()
            },
            ..TempCalib::default()
        };
        let gcode = temperature_tower(&calib).unwrap().gcode;
        let fans = |n| {
            layer_lines(&gcode, n)
                .into_iter()
                .filter(|l| l.starts_with("M106"))
                .collect::<Vec<_>>()
        };
        assert_eq!(fans(0), vec!["M106 S0"]);
        assert!(fans(1).is_empty() && fans(2).is_empty());
        assert_eq!(fans(3), vec!["M106 S51"]);
        assert!(!gcode.contains("M106 S128") && !gcode.contains("M106 S255"));
    }

    #[test]
    fn towers_ramp_the_fan_like_a_slice() {
        let towers = [
            (
                "pa",
                pressure_advance_tower(&PaCalib::default()).unwrap().gcode,
            ),
            ("flow", flow_tower(&FlowCalib::default()).unwrap().gcode),
            (
                "temp",
                temperature_tower(&TempCalib::default()).unwrap().gcode,
            ),
            (
                "retract",
                retract_tower(&RetractCalib::default()).unwrap().gcode,
            ),
        ];
        for (name, gcode) in &towers {
            assert!(
                !layer_lines(gcode, 0)
                    .iter()
                    .any(|l| l.starts_with("M106 S") && *l != "M106 S0"),
                "{name}: fan on layer 0"
            );
            assert!(
                layer_lines(gcode, 1).contains(&"M106 S128"),
                "{name}: layer 1 is not at half fan"
            );
            assert!(
                layer_lines(gcode, 2).contains(&"M106 S255"),
                "{name}: layer 2 is not at full fan"
            );
            assert!(
                gcode.contains("M106 S0\nM104 S0\nM140 S0\n"),
                "{name}: fan left on at the end"
            );
        }
    }

    #[test]
    fn the_temperature_tower_waits_with_the_nozzle_off_the_part() {
        let out = temperature_tower(&TempCalib::default()).unwrap();
        let body = &out.gcode[out.gcode.find("G28").unwrap()..];
        let mut z = 0.0;
        let mut waits = 0;
        let mut top = 0.0_f64;
        for line in body.lines() {
            if let Some(v) = line
                .strip_prefix("G1 ")
                .and_then(|m| m.split_whitespace().find_map(|w| w.strip_prefix('Z')))
            {
                z = v.parse().unwrap();
            }
            if line.starts_with("G1 ") && line.contains(" E") && line.contains(" X") {
                top = top.max(z);
            }
            // The first band waits before anything is printed.
            if line.starts_with("M109 ") && top > 0.0 {
                waits += 1;
                assert!(
                    z >= top + 2.0,
                    "M109 at Z{z} over a tower printed to Z{top}"
                );
            }
        }
        assert!(waits > 0, "no wait over the printed tower");
    }

    #[test]
    fn a_printer_slower_than_10_mm_s_at_the_bead_still_gets_towers() {
        // 0.5 mm^3/s over a 0.45 x 0.2 mm bead caps the feed at 5.6 mm/s.
        let profile = PrinterProfile {
            max_volumetric_mm3_s: 0.5,
            ..PrinterProfile::default()
        };
        let feeds = |gcode: &str| -> (f64, f64) {
            gcode
                .lines()
                .filter(|l| l.starts_with("G1 ") && l.contains(" E") && l.contains(" X"))
                .filter_map(|l| l.split_whitespace().find_map(|w| w.strip_prefix('F')?.parse().ok()))
                .fold((f64::INFINITY, 0.0), |(lo, hi), f: f64| (lo.min(f), hi.max(f)))
        };
        let pa = pressure_advance_tower(&PaCalib {
            profile: profile.clone(),
            ..PaCalib::default()
        })
        .unwrap();
        let flow = flow_tower(&FlowCalib {
            profile: profile.clone(),
            ..FlowCalib::default()
        })
        .unwrap();
        let temp = temperature_tower(&TempCalib {
            profile,
            ..TempCalib::default()
        })
        .unwrap();
        for (name, gcode) in [("flow", &flow.gcode), ("temp", &temp.gcode)] {
            let (_, top) = feeds(gcode);
            assert!(top > 0.0 && top <= 5.6 * 60.0, "{name}: fastest print feed F{top}");
        }
        // The fast pass keeps its 5 mm/s over the slow one, as it always has.
        let (slow, _) = feeds(&pa.gcode);
        assert!(slow <= 5.6 * 60.0, "pa: slowest print feed F{slow}");
    }

    #[test]
    fn klipper_bands_step_and_sit_at_the_right_z() {
        let out = pressure_advance_tower(&PaCalib {
            end: 0.04,
            step: 0.02,
            band_height: 1.0,
            ..PaCalib::default()
        })
        .unwrap();
        let values = ks(&out.gcode);
        assert_eq!(values, vec![0.0, 0.02, 0.04]);
        assert_eq!(out.bands.len(), 3);
        assert!((out.bands[0].z0 - 0.2).abs() < 1e-6);
        assert!((out.bands[0].z1 - 1.0).abs() < 1e-6);
        assert!((out.bands[1].z0 - 1.2).abs() < 1e-6);
        assert!((out.bands[2].z1 - 3.0).abs() < 1e-6);
        assert!(out.final_e > 10.0 && out.final_e < 500.0, "E {}", out.final_e);
        assert!(out.gcode.contains("TYPE:PA_FAST"));
        assert!(out.gcode.contains("F2400"), "slow 40 mm/s");
        assert!(out.fast_mm_s > out.slow_mm_s + 20.0);
        let fast_f = format!("F{}", (out.fast_mm_s * 60.0).round() as i32);
        assert!(out.gcode.contains(&fast_f));
        // Every band's layers fall inside its Z window.
        let mut band_i = 0usize;
        for line in out.gcode.lines() {
            if let Some(rest) = line.strip_prefix(";LAYER:") {
                let mut z = 0.0;
                for tok in rest.split_whitespace() {
                    if let Some(v) = tok.strip_prefix("Z:") {
                        z = v.parse().unwrap();
                    }
                }
                let band = &out.bands[band_i.min(out.bands.len() - 1)];
                if z > band.z1 + 1e-6 {
                    band_i += 1;
                }
                let band = &out.bands[band_i];
                assert!(
                    z + 1e-6 >= band.z0 && z <= band.z1 + 1e-6,
                    "layer Z {z} outside band {} {:.3}..{:.3}",
                    band.index,
                    band.z0,
                    band.z1
                );
            }
        }
    }

    #[test]
    fn marlin_emits_m900_and_rejects_a_bad_range() {
        let out = pressure_advance_tower(&PaCalib {
            firmware: PaFirmware::Marlin,
            start: 0.1,
            end: 0.3,
            step: 0.1,
            band_height: 0.4,
            ..PaCalib::default()
        })
        .unwrap();
        assert!(out.gcode.contains("M900 K0.1000"));
        assert!(out.gcode.contains("M900 K0.2000"));
        assert!(out.gcode.contains("M900 K0.3000"));
        assert!(!out.gcode.contains("SET_PRESSURE_ADVANCE"));
        assert!(pressure_advance_tower(&PaCalib {
            end: 0.0,
            start: 0.1,
            ..PaCalib::default()
        })
        .is_err());
    }

    fn first_extrude_e(gcode: &str) -> f64 {
        gcode
            .lines()
            .find_map(|line| {
                if !line.starts_with("G1 ") || !line.contains(" E") {
                    return None;
                }
                line.split_whitespace()
                    .find_map(|tok| tok.strip_prefix('E')?.parse().ok())
            })
            .unwrap()
    }

    #[test]
    fn flow_bands_scale_extrusion_and_skip_m221() {
        let out = flow_tower(&FlowCalib {
            start: 0.9,
            end: 1.1,
            step: 0.1,
            band_height: 0.4,
            ..FlowCalib::default()
        })
        .unwrap();
        let values: Vec<f64> = out.bands.iter().map(|b| b.flow).collect();
        assert_eq!(values, vec![0.9, 1.0, 1.1]);
        assert!((out.bands[0].z0 - 0.2).abs() < 1e-6);
        assert!((out.bands[0].z1 - 0.4).abs() < 1e-6);
        assert!(out.gcode.contains("TYPE:FLOW_WALL"));
        assert!(!out.gcode.contains("M221"));
        let one = flow_tower(&FlowCalib {
            start: 1.0,
            end: 1.0,
            step: 0.05,
            band_height: 0.2,
            ..FlowCalib::default()
        })
        .unwrap();
        let up = flow_tower(&FlowCalib {
            start: 1.1,
            end: 1.1,
            step: 0.05,
            band_height: 0.2,
            ..FlowCalib::default()
        })
        .unwrap();
        let ratio = up.final_e / one.final_e;
        assert!((ratio - 1.1).abs() < 1e-9, "ratio {ratio}");
        let printed = first_extrude_e(&up.gcode) / first_extrude_e(&one.gcode);
        assert!((printed - 1.1).abs() < 1e-4, "printed {printed}");
        assert!(flow_tower(&FlowCalib {
            start: 1.2,
            end: 0.9,
            ..FlowCalib::default()
        })
        .is_err());
        assert!(flow_tower(&FlowCalib {
            start: 0.2,
            end: 0.4,
            step: 0.1,
            ..FlowCalib::default()
        })
        .is_err());
    }

    #[test]
    fn temperature_bands_wait_and_reject_a_cold_start() {
        let out = temperature_tower(&TempCalib {
            start: 200.0,
            end: 220.0,
            step: 10.0,
            band_height: 0.4,
            ..TempCalib::default()
        })
        .unwrap();
        let temps: Vec<f64> = out.bands.iter().map(|b| b.temp).collect();
        assert_eq!(temps, vec![200.0, 210.0, 220.0]);
        assert!(out.gcode.contains("M109 S200"));
        assert!(out.gcode.contains("M109 S210"));
        assert!(out.gcode.contains("M109 S220"));
        assert!(out.gcode.contains("TYPE:TEMP_WALL"));
        assert!((out.bands[0].z0 - 0.2).abs() < 1e-6);
        assert!(temperature_tower(&TempCalib {
            start: 100.0,
            end: 140.0,
            step: 10.0,
            ..TempCalib::default()
        })
        .is_err());
        assert!(temperature_tower(&TempCalib {
            start: 220.0,
            end: 200.0,
            ..TempCalib::default()
        })
        .is_err());
    }

    #[test]
    fn retract_bands_pull_between_posts() {
        let out = retract_tower(&RetractCalib {
            start: 0.4,
            end: 0.8,
            step: 0.2,
            band_height: 0.2,
            speed_mm_s: 45.0,
            ..RetractCalib::default()
        })
        .unwrap();
        let lengths: Vec<f64> = out.bands.iter().map(|b| b.length).collect();
        assert_eq!(lengths, vec![0.4, 0.6, 0.8]);
        assert!(out.gcode.contains("TYPE:RETRACT_POST"));
        assert!(out.gcode.contains("F2700"));
        assert!(out.gcode.contains("G1 E"));
        assert!(retract_tower(&RetractCalib {
            start: 1.0,
            end: 0.2,
            ..RetractCalib::default()
        })
        .is_err());
        assert!(retract_tower(&RetractCalib {
            speed_mm_s: 1.0,
            ..RetractCalib::default()
        })
        .is_err());
    }
}
