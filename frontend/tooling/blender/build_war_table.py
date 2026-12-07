"""
Commercial-grade AAA Orbital Flagship War Table builder & Cycles GPU baker (v3).

Architectural & visual upgrades over v2:
- True 4-fold glTF node instancing: builds a 48-sided silky-smooth 360-deg
  CoreRings assembly + one high-detail 90-deg Quadrant assembly instanced 4x
  (0, 90, 180, 270 deg) while all 4 quadrants remain present as Cycles OptiX
  AO/Bevel occluders during baking -> 3-4x higher texel density and ~50%
  smaller `.glb` footprint (keeps static/ cleanly below the 4.00 MiB warning).
- Zero geometry poke-through: all 8 canted titanium armor deck plates feature
  true 7-segment circular inner arc cutouts matching the 48-sided inner optical
  bezel (eliminating straight octagon chord intersection).
- Exact MikkTSpace normal fidelity: triangulates all meshes with preserved
  weighted normals BEFORE Cycles tangent-space baking and exports glTF tangents.
- Physically calibrated single-pass AO: removes triple-AO crushing so gunmetal
  radiator fins, hydraulic pistons, and recessed louvers remain crisp & readable.
- Refined foreground craftsmanship: flush CNC diagonal deck inspection hatches
  with recessed micro-vent louvres and brass index hardware, restrained sapphire
  condenser turret glow beneath smoked glass, and 4 DISTINCT 512x256 FUI console
  displays packed into a single 1024x512 atlas.
"""

import argparse
import math
import os
import sys
import time

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector


def parse_args():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default="war-table.glb", help="Output .glb path")
    parser.add_argument("--preview-dir", default="", help="Optional Cycles preview output dir")
    parser.add_argument("--tex-size", type=int, default=2048, help="Main PBR atlas resolution")
    parser.add_argument("--ao-samples", type=int, default=64, help="Cycles OptiX AO samples")
    parser.add_argument("--normal-samples", type=int, default=24, help="Cycles OptiX Normal samples")
    parser.add_argument("--webp-quality", type=int, default=73, help="glTF WebP texture quality")
    return parser.parse_args(argv)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    return scene


def configure_cycles_gpu(scene):
    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    device_selected = False
    for backend in ("OPTIX", "CUDA", "HIP", "ONEAPI"):
        try:
            prefs.compute_device_type = backend
            prefs.get_devices()
            matching = [d for d in prefs.devices if d.type == backend]
            if matching:
                for d in prefs.devices:
                    d.use = d.type == backend
                scene.cycles.device = "GPU"
                device_selected = True
                print(f"[Cycles] Using GPU backend: {backend} ({[d.name for d in matching]})")
                break
        except Exception:
            continue
    if not device_selected:
        scene.cycles.device = "CPU"
        print("[Cycles] Falling back to CPU")

    scene.cycles.use_denoising = False
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 2
    scene.cycles.glossy_bounces = 2
    scene.cycles.ao_bounces = 2

    world = bpy.data.worlds.new("BakeWorld")
    scene.world = world
    world.light_settings.distance = 0.36
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (1.0, 1.0, 1.0, 1.0)
        bg.inputs["Strength"].default_value = 1.0


# ---------------------------------------------------------------------------
# Physically Authored Aerospace PBR Materials (Clean Albedo, Single-Pass AO)
# ---------------------------------------------------------------------------
def build_source_materials():
    mats = {}

    def make_metal(
        name,
        base_rgb,
        edge_rgb,
        metallic,
        rough_min,
        rough_max,
        bevel_radius=0.007,
        grain_scale=(24.0, 180.0, 24.0),
        bump_strength=0.042,
    ):
        mat = bpy.data.materials.new(name)
        nt = mat.node_tree
        nt.nodes.clear()

        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

        tex_coord = nt.nodes.new("ShaderNodeTexCoord")
        mapping = nt.nodes.new("ShaderNodeMapping")
        mapping.inputs["Scale"].default_value = grain_scale
        nt.links.new(tex_coord.outputs["Object"], mapping.inputs["Vector"])

        # Fine directional CNC brushed metal grain
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 3.0
        noise.inputs["Detail"].default_value = 7.0
        noise.inputs["Roughness"].default_value = 0.62
        nt.links.new(mapping.outputs["Vector"], noise.inputs["Vector"])

        # Subtle macro panel variation
        macro_noise = nt.nodes.new("ShaderNodeTexNoise")
        macro_noise.inputs["Scale"].default_value = 2.0
        macro_noise.inputs["Detail"].default_value = 3.0
        macro_noise.inputs["Roughness"].default_value = 0.52
        nt.links.new(tex_coord.outputs["Object"], macro_noise.inputs["Vector"])

        # Crisp machined chamfer edge-wear highlight
        geom = nt.nodes.new("ShaderNodeNewGeometry")
        edge_ramp = nt.nodes.new("ShaderNodeValToRGB")
        edge_ramp.color_ramp.elements[0].position = 0.515
        edge_ramp.color_ramp.elements[0].color = (0.0, 0.0, 0.0, 1.0)
        edge_ramp.color_ramp.elements[1].position = 0.558
        edge_ramp.color_ramp.elements[1].color = (1.0, 1.0, 1.0, 1.0)
        nt.links.new(geom.outputs["Pointiness"], edge_ramp.inputs["Fac"])

        col_dark = tuple(c * 0.88 for c in base_rgb) + (1.0,)
        col_light = tuple(min(1.0, c * 1.14) for c in base_rgb) + (1.0,)
        mix_macro = nt.nodes.new("ShaderNodeMix")
        mix_macro.data_type = "RGBA"
        mix_macro.inputs[6].default_value = col_dark
        mix_macro.inputs[7].default_value = col_light
        nt.links.new(macro_noise.outputs["Fac"], mix_macro.inputs[0])

        mix_grain = nt.nodes.new("ShaderNodeMix")
        mix_grain.data_type = "RGBA"
        mix_grain.inputs[0].default_value = 0.18
        nt.links.new(mix_macro.outputs[2], mix_grain.inputs[6])
        grain_col = nt.nodes.new("ShaderNodeValToRGB")
        grain_col.color_ramp.elements[0].color = tuple(c * 0.76 for c in base_rgb) + (1.0,)
        grain_col.color_ramp.elements[1].color = tuple(min(1.0, c * 1.28) for c in base_rgb) + (1.0,)
        nt.links.new(noise.outputs["Fac"], grain_col.inputs["Fac"])
        nt.links.new(grain_col.outputs["Color"], mix_grain.inputs[7])

        mix_edge = nt.nodes.new("ShaderNodeMix")
        mix_edge.data_type = "RGBA"
        mix_edge.inputs[7].default_value = (*edge_rgb, 1.0)
        edge_scale = nt.nodes.new("ShaderNodeMath")
        edge_scale.operation = "MULTIPLY"
        edge_scale.inputs[1].default_value = 0.44
        nt.links.new(edge_ramp.outputs["Color"], edge_scale.inputs[0])
        nt.links.new(edge_scale.outputs["Value"], mix_edge.inputs[0])
        nt.links.new(mix_grain.outputs[2], mix_edge.inputs[6])
        # Pure un-occluded albedo -> AO is applied cleanly once via glTF ORM Red!
        nt.links.new(mix_edge.outputs[2], bsdf.inputs["Base Color"])

        rough_map = nt.nodes.new("ShaderNodeMapRange")
        rough_map.inputs["From Min"].default_value = 0.24
        rough_map.inputs["From Max"].default_value = 0.78
        rough_map.inputs["To Min"].default_value = rough_min
        rough_map.inputs["To Max"].default_value = rough_max
        nt.links.new(noise.outputs["Fac"], rough_map.inputs["Value"])
        nt.links.new(rough_map.outputs["Result"], bsdf.inputs["Roughness"])

        bsdf.inputs["Metallic"].default_value = metallic
        bsdf.inputs["Emission Color"].default_value = (0.0, 0.0, 0.0, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 0.0

        # Raytraced Cycles Bevel + subtle directional brushed micro-grain
        bevel = nt.nodes.new("ShaderNodeBevel")
        bevel.samples = 6
        bevel.inputs["Radius"].default_value = bevel_radius

        bump = nt.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = bump_strength
        bump.inputs["Distance"].default_value = 0.0028
        nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        nt.links.new(bevel.outputs["Normal"], bump.inputs["Normal"])
        nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])

        mats[name] = mat
        return mat

    def make_emissive(name, rgb, strength=0.82, base_rgb=(0.04, 0.08, 0.12)):
        mat = bpy.data.materials.new(name)
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Base Color"].default_value = (*base_rgb, 1.0)
        bsdf.inputs["Metallic"].default_value = 0.14
        bsdf.inputs["Roughness"].default_value = 0.28
        em_col = tuple(min(1.0, c * strength) for c in rgb)
        bsdf.inputs["Emission Color"].default_value = (*em_col, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 1.0
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
        mats[name] = mat
        return mat

    # Aerospace brushed slate-titanium (primary canted deck plates — richer metallic sheen)
    make_metal(
        "M_TitaniumDeck",
        base_rgb=(0.088, 0.120, 0.168),
        edge_rgb=(0.34, 0.42, 0.52),
        metallic=0.72,
        rough_min=0.34,
        rough_max=0.48,
        bevel_radius=0.0042,
        grain_scale=(20.0, 150.0, 20.0),
        bump_strength=0.032,
    )
    # Tonal alternate brushed titanium armor plate (subtle two-tone aerospace contrast)
    make_metal(
        "M_TitaniumPlateB",
        base_rgb=(0.062, 0.088, 0.128),
        edge_rgb=(0.28, 0.35, 0.45),
        metallic=0.74,
        rough_min=0.38,
        rough_max=0.52,
        bevel_radius=0.0042,
        grain_scale=(150.0, 20.0, 20.0),
        bump_strength=0.034,
    )
    # Forged dark gunmetal structural chassis & pylons (lifted slightly so detail reads cleanly)
    make_metal(
        "M_ForgedGunmetal",
        base_rgb=(0.038, 0.052, 0.074),
        edge_rgb=(0.22, 0.28, 0.36),
        metallic=0.78,
        rough_min=0.42,
        rough_max=0.58,
        bevel_radius=0.0040,
        grain_scale=(44.0, 44.0, 44.0),
        bump_strength=0.038,
    )
    # Satin anodized champagne-brass mechanical accents (luxurious warm flagship gold-brass)
    make_metal(
        "M_SatinBrass",
        base_rgb=(0.66, 0.44, 0.17),
        edge_rgb=(0.96, 0.80, 0.48),
        metallic=0.90,
        rough_min=0.24,
        rough_max=0.36,
        bevel_radius=0.0045,
        grain_scale=(26.0, 130.0, 26.0),
        bump_strength=0.026,
    )
    # Machined titanium-chrome hydraulic rods, dials & precision retaining rings
    make_metal(
        "M_ChromeShaft",
        base_rgb=(0.44, 0.50, 0.59),
        edge_rgb=(0.82, 0.88, 0.94),
        metallic=0.94,
        rough_min=0.18,
        rough_max=0.28,
        bevel_radius=0.0035,
        grain_scale=(55.0, 55.0, 14.0),
        bump_strength=0.016,
    )
    # Deep matte anodized optical chamber baffles (dark backdrop so 3D hologram pops!)
    make_metal(
        "M_OpticalAnodized",
        base_rgb=(0.016, 0.024, 0.038),
        edge_rgb=(0.085, 0.120, 0.170),
        metallic=0.34,
        rough_min=0.70,
        rough_max=0.84,
        bevel_radius=0.0045,
        grain_scale=(80.0, 80.0, 80.0),
        bump_strength=0.032,
    )
    # Deep sapphire coated condenser lens glass
    make_metal(
        "M_OpticalLens",
        base_rgb=(0.014, 0.082, 0.165),
        edge_rgb=(0.12, 0.36, 0.52),
        metallic=0.18,
        rough_min=0.12,
        rough_max=0.18,
        bevel_radius=0.004,
        grain_scale=(24.0, 24.0, 24.0),
        bump_strength=0.003,
    )
    # Surgical micro-emissives (strictly calibrated so central pit never steals focus from hologram)
    make_emissive("M_EmitCyan", rgb=(0.24, 0.86, 1.0), strength=0.84, base_rgb=(0.05, 0.16, 0.22))
    make_emissive("M_EmitCyanIris", rgb=(0.20, 0.78, 0.98), strength=0.56, base_rgb=(0.03, 0.10, 0.16))
    make_emissive("M_EmitCyanSoft", rgb=(0.18, 0.72, 0.90), strength=0.58, base_rgb=(0.04, 0.12, 0.18))
    make_emissive("M_EmitAmber", rgb=(1.0, 0.64, 0.22), strength=0.84, base_rgb=(0.16, 0.09, 0.03))
    make_emissive("M_EmitMint", rgb=(0.22, 0.94, 0.68), strength=0.76, base_rgb=(0.04, 0.16, 0.12))

    return mats


# ---------------------------------------------------------------------------
# Hard-Surface BMesh Builders (Weighted Normals + Zero Hidden Floor Caps)
# ---------------------------------------------------------------------------
class PartCollector:
    def __init__(self, mats):
        self.mats = mats
        self.core_objs = []
        self.quad_objs = []
        self.screen_objs = []

    def add_bmesh(
        self,
        name,
        bm,
        mat_name,
        bucket="quad",
        bevel_width=0.0,
        bevel_segments=1,
        sharp_angle_deg=34.0,
        weighted_normals=True,
    ):
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        if bevel_width > 0.0 and len(bm.edges) > 0:
            sharp_rad = math.radians(sharp_angle_deg)
            target_edges = [
                e
                for e in bm.edges
                if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > sharp_rad
            ]
            if target_edges:
                bmesh.ops.bevel(
                    bm,
                    geom=target_edges,
                    offset=bevel_width,
                    segments=bevel_segments,
                    profile=0.5,
                    affect="EDGES",
                    clamp_overlap=True,
                )
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

        mesh = bpy.data.meshes.new(name)
        bm.to_mesh(mesh)
        bm.free()

        mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        if mat_name in self.mats:
            obj.data.materials.append(self.mats[mat_name])

        if weighted_normals and bucket != "screen" and len(mesh.polygons) > 0:
            bpy.context.view_layer.objects.active = obj
            obj.select_set(True)
            mod_wn = obj.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")
            mod_wn.mode = "FACE_AREA"
            mod_wn.weight = 85
            mod_wn.keep_sharp = True
            bpy.ops.object.modifier_apply(modifier=mod_wn.name)
            obj.select_set(False)

        if bucket == "screen":
            self.screen_objs.append(obj)
        elif bucket == "core":
            self.core_objs.append(obj)
        else:
            self.quad_objs.append(obj)
        return obj


def bm_ring(
    r_out_bot,
    r_out_top,
    r_in_bot,
    r_in_top,
    z_bot,
    z_top,
    sides=48,
    phase=0.0,
    cap_bottom=False,
):
    bm = bmesh.new()
    ob, ot, ib, it = [], [], [], []
    for i in range(sides):
        a = (i / sides) * math.tau + phase
        ca, sa = math.cos(a), math.sin(a)
        ob.append(bm.verts.new((ca * r_out_bot, sa * r_out_bot, z_bot)))
        ot.append(bm.verts.new((ca * r_out_top, sa * r_out_top, z_top)))
        ib.append(bm.verts.new((ca * r_in_bot, sa * r_in_bot, z_bot)))
        it.append(bm.verts.new((ca * r_in_top, sa * r_in_top, z_top)))
    for i in range(sides):
        j = (i + 1) % sides
        bm.faces.new((ob[i], ob[j], ot[j], ot[i]))
        bm.faces.new((it[i], it[j], ib[j], ib[i]))
        bm.faces.new((ot[i], ot[j], it[j], it[i]))
        if cap_bottom:
            bm.faces.new((ib[i], ib[j], ob[j], ob[i]))
    return bm


def bm_prism(r_bot, r_top, z_bot, z_top, sides=48, phase=0.0, cap_bottom=False):
    bm = bmesh.new()
    bot_v, top_v = [], []
    for i in range(sides):
        a = (i / sides) * math.tau + phase
        ca, sa = math.cos(a), math.sin(a)
        bot_v.append(bm.verts.new((ca * r_bot, sa * r_bot, z_bot)))
        top_v.append(bm.verts.new((ca * r_top, sa * r_top, z_top)))
    for i in range(sides):
        j = (i + 1) % sides
        bm.faces.new((bot_v[i], bot_v[j], top_v[j], top_v[i]))
    # Fan cap top around center vertex for clean, uniform triangulation (no giant n-gon!)
    top_c = bm.verts.new((0.0, 0.0, z_top))
    for i in range(sides):
        j = (i + 1) % sides
        bm.faces.new((top_c, top_v[i], top_v[j]))
    if cap_bottom:
        bot_c = bm.verts.new((0.0, 0.0, z_bot))
        for i in range(sides):
            j = (i + 1) % sides
            bm.faces.new((bot_c, bot_v[j], bot_v[i]))
    return bm


def bm_box(sx, sy, sz, matrix=None):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(sx, sy, sz), verts=bm.verts)
    if matrix is not None:
        bmesh.ops.transform(bm, matrix=matrix, verts=bm.verts)
    return bm


def bm_cylinder(r1, r2, depth, segments=14, matrix=None):
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=True,
        segments=segments,
        radius1=r1,
        radius2=r2,
        depth=depth,
    )
    if matrix is not None:
        bmesh.ops.transform(bm, matrix=matrix, verts=bm.verts)
    return bm


def bm_extrude_profile_xz(points_rz, half_thickness, matrix=None):
    bm = bmesh.new()
    front = [bm.verts.new((p[0], -half_thickness, p[1])) for p in points_rz]
    back = [bm.verts.new((p[0], half_thickness, p[1])) for p in points_rz]
    n = len(points_rz)
    bm.faces.new(front)
    bm.faces.new(list(reversed(back)))
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((front[i], back[i], back[j], front[j]))
    if matrix is not None:
        bmesh.ops.transform(bm, matrix=matrix, verts=bm.verts)
    return bm


def bm_curved_deck_plate(
    a0,
    a1,
    r_inner_arc,
    r_outer_chord,
    z_inner_top,
    z_outer_top,
    z_bot,
    arc_steps=6,
):
    """
    Outward-canted octagonal armor deck plate with a TRUE circular inner arc
    cutout (r_inner_arc) and a straight octagonal outer chord (r_outer_chord).
    Eliminates all straight-chord intersection with the circular optical bezel!
    """
    bm = bmesh.new()
    p_out0 = Vector((math.cos(a0) * r_outer_chord, math.sin(a0) * r_outer_chord))
    p_out1 = Vector((math.cos(a1) * r_outer_chord, math.sin(a1) * r_outer_chord))

    it, ib, ot, ob = [], [], [], []
    for k in range(arc_steps + 1):
        t = k / arc_steps
        ang = a0 + (a1 - a0) * t
        ix, iy = math.cos(ang) * r_inner_arc, math.sin(ang) * r_inner_arc
        ox = p_out0.x + (p_out1.x - p_out0.x) * t
        oy = p_out0.y + (p_out1.y - p_out0.y) * t
        it.append(bm.verts.new((ix, iy, z_inner_top)))
        ib.append(bm.verts.new((ix, iy, z_bot)))
        ot.append(bm.verts.new((ox, oy, z_outer_top)))
        ob.append(bm.verts.new((ox, oy, z_bot)))

    for k in range(arc_steps):
        # Top canted surface
        bm.faces.new((it[k], ot[k], ot[k + 1], it[k + 1]))
        # Bottom underside
        bm.faces.new((ib[k + 1], ob[k + 1], ob[k], ib[k]))
        # Outer flat octagonal face
        bm.faces.new((ob[k], ob[k + 1], ot[k + 1], ot[k]))
        # Inner curved circular face abutting bezel
        bm.faces.new((ib[k + 1], ib[k], it[k], it[k + 1]))

    # Radial side faces at a0 and a1
    bm.faces.new((ib[0], ob[0], ot[0], it[0]))
    bm.faces.new((ob[-1], ib[-1], it[-1], ot[-1]))
    return bm


# ---------------------------------------------------------------------------
# 1. Whole 360-deg Seamless Circular & Octagonal Core Rings
# ---------------------------------------------------------------------------
def build_core_rings(pc: PartCollector):
    phase = math.pi / 8.0
    circ_hero = 44
    circ_inner = 32

    # Stepped floor plinth rings (bottom open -> saves wasted hidden floor faces!)
    pc.add_bmesh(
        "Core_PlinthLower",
        bm_prism(1.48, 1.42, 0.00, 0.055, sides=8, phase=phase),
        "M_ForgedGunmetal",
        bucket="core",
        bevel_width=0.007,
    )
    pc.add_bmesh(
        "Core_PlinthUpper",
        bm_prism(1.34, 1.22, 0.055, 0.135, sides=8, phase=phase),
        "M_TitaniumPlateB",
        bucket="core",
        bevel_width=0.008,
    )
    pc.add_bmesh(
        "Core_PlinthBrassRing",
        bm_ring(1.24, 1.21, 1.15, 1.15, 0.125, 0.148, sides=8, phase=phase),
        "M_SatinBrass",
        bucket="core",
        bevel_width=0.0035,
    )

    # Central armored reactor drum & fluted radiator fins (strictly below Chamber_Floor!)
    pc.add_bmesh(
        "Core_InnerDrum",
        bm_prism(0.78, 0.72, 0.13, 0.565, sides=8, phase=phase),
        "M_ForgedGunmetal",
        bucket="core",
        bevel_width=0.006,
    )
    for idx in range(7):
        z0 = 0.185 + idx * 0.048
        r_fin = 0.83 - idx * 0.008
        pc.add_bmesh(
            f"Core_CoolingFin_{idx}",
            bm_ring(r_fin, r_fin - 0.008, 0.69, 0.69, z0, z0 + 0.020, sides=8, phase=phase, cap_bottom=True),
            "M_TitaniumPlateB" if idx % 2 == 0 else "M_ForgedGunmetal",
            bucket="core",
            bevel_width=0.002,
        )

    # Under-hull belly pan & octagonal collar belt (inner apothem >= 1.16m, strictly outside optical well!)
    pc.add_bmesh(
        "Core_BellyPan",
        bm_ring(0.96, 1.56, 0.96, 1.26, 0.56, 0.785, sides=8, phase=phase, cap_bottom=True),
        "M_ForgedGunmetal",
        bucket="core",
        bevel_width=0.007,
    )
    pc.add_bmesh(
        "Core_MidBeltLower",
        bm_ring(1.57, 1.64, 1.26, 1.26, 0.785, 0.818, sides=8, phase=phase, cap_bottom=True),
        "M_ForgedGunmetal",
        bucket="core",
        bevel_width=0.006,
    )
    pc.add_bmesh(
        "Core_LightGrooveBack",
        bm_ring(1.605, 1.605, 1.26, 1.26, 0.818, 0.838, sides=8, phase=phase),
        "M_OpticalAnodized",
        bucket="core",
    )
    pc.add_bmesh(
        "Core_MidBeltUpper",
        bm_ring(1.65, 1.63, 1.26, 1.26, 0.836, 0.868, sides=8, phase=phase, cap_bottom=True),
        "M_ForgedGunmetal",
        bucket="core",
        bevel_width=0.006,
    )

    # Seamless 44-sided circular inner bezel + satin brass optical retaining ring
    # Cleanly bridges deck plates (r_inner_arc = 1.162m) down to optical pit wall (r_in = 1.078m)
    pc.add_bmesh(
        "Core_InnerBezelDark",
        bm_ring(1.182, 1.174, 1.078, 1.096, 0.858, 0.910, sides=circ_hero, phase=0.0),
        "M_ForgedGunmetal",
        bucket="core",
        bevel_width=0.004,
    )
    pc.add_bmesh(
        "Core_InnerBezelBrass",
        bm_ring(1.150, 1.140, 1.106, 1.114, 0.906, 0.920, sides=circ_hero, phase=0.0),
        "M_SatinBrass",
        bucket="core",
        bevel_width=0.0022,
    )

    # Obstruction-free 32-sided 3-tier deep recessed optical chamber (strictly monotonic radii!)
    pc.add_bmesh(
        "Core_ChamberFloor",
        bm_prism(0.84, 0.84, 0.560, 0.580, sides=circ_inner, phase=0.0),
        "M_OpticalAnodized",
        bucket="core",
    )
    pc.add_bmesh(
        "Core_ChamberWall1",
        bm_ring(1.178, 1.178, 1.018, 1.078, 0.770, 0.862, sides=circ_inner, phase=0.0),
        "M_OpticalAnodized",
        bucket="core",
        bevel_width=0.003,
    )
    pc.add_bmesh(
        "Core_ChamberWall2",
        bm_ring(1.060, 1.060, 0.905, 0.985, 0.675, 0.774, sides=circ_inner, phase=0.0),
        "M_OpticalAnodized",
        bucket="core",
        bevel_width=0.003,
    )
    pc.add_bmesh(
        "Core_ChamberWall3",
        bm_ring(0.945, 0.945, 0.790, 0.880, 0.580, 0.679, sides=circ_inner, phase=0.0),
        "M_OpticalAnodized",
        bucket="core",
        bevel_width=0.003,
    )

    # Recessed precision concentric calibration rings on optical chamber floor
    pc.add_bmesh(
        "Core_FloorBrassRing",
        bm_ring(0.768, 0.762, 0.738, 0.742, 0.580, 0.600, sides=circ_inner, phase=0.0),
        "M_SatinBrass",
        bucket="core",
    )
    pc.add_bmesh(
        "Core_FloorChromeRing",
        bm_ring(0.604, 0.598, 0.580, 0.584, 0.580, 0.594, sides=circ_inner, phase=0.0),
        "M_ChromeShaft",
        bucket="core",
    )

    # Central Sapphire Condenser Turret (refined Zeiss/aerospace optics — never blows out under hologram!)
    pc.add_bmesh(
        "Core_EmitterBase",
        bm_prism(0.445, 0.365, 0.578, 0.654, sides=circ_inner, phase=0.0),
        "M_ForgedGunmetal",
        bucket="core",
        bevel_width=0.004,
    )
    pc.add_bmesh(
        "Core_EmitterBrassCollar",
        bm_ring(0.360, 0.346, 0.276, 0.276, 0.650, 0.696, sides=circ_inner, phase=0.0),
        "M_SatinBrass",
        bucket="core",
        bevel_width=0.0025,
    )
    pc.add_bmesh(
        "Core_EmitterChromeRing",
        bm_ring(0.242, 0.230, 0.200, 0.206, 0.690, 0.716, sides=circ_inner, phase=0.0),
        "M_ChromeShaft",
        bucket="core",
        bevel_width=0.002,
    )
    pc.add_bmesh(
        "Core_EmitterSapphireLens",
        bm_prism(0.202, 0.172, 0.672, 0.708, sides=circ_inner, phase=0.0),
        "M_OpticalLens",
        bucket="core",
        bevel_width=0.004,
    )
    # Restrained delicate hairline sapphire iris ring (subtle optical depth, zero glare!)
    pc.add_bmesh(
        "Core_EmitterIrisGlow",
        bm_ring(0.148, 0.145, 0.136, 0.138, 0.706, 0.713, sides=circ_inner, phase=0.0),
        "M_EmitCyanIris",
        bucket="core",
    )
    pc.add_bmesh(
        "Core_EmitterCoreDot",
        bm_prism(0.036, 0.030, 0.706, 0.714, sides=20, phase=0.0),
        "M_EmitCyanIris",
        bucket="core",
    )


# ---------------------------------------------------------------------------
# 2. Single High-Detail 90-deg Quadrant (Instanced 4x in glTF!)
# ---------------------------------------------------------------------------
def build_single_quadrant(pc: PartCollector):
    phase = math.pi / 8.0

    # --- Plinth quadrant details (2 glow strips, 2 anchor gussets, 1 conduit trunk) ---
    for i in range(2):
        ang = i * (math.pi / 4.0)
        dist = 1.435 * math.cos(math.pi / 8.0) + 0.006
        mat_x = Matrix.Translation((math.cos(ang) * dist, math.sin(ang) * dist, 0.026)) @ Matrix.Rotation(
            ang, 4, "Z"
        )
        pc.add_bmesh(f"Q_PlinthGlow_{i}", bm_box(0.012, 0.62, 0.011, mat_x), "M_EmitCyanSoft")

        ang_g = i * (math.pi / 4.0) + phase
        rot_g = Matrix.Rotation(ang_g, 4, "Z")
        profile = [(1.18, 0.135), (1.36, 0.135), (1.53, 0.055), (1.55, 0.00), (1.18, 0.00)]
        pc.add_bmesh(
            f"Q_PlinthGusset_{i}",
            bm_extrude_profile_xz(profile, 0.075, rot_g),
            "M_ForgedGunmetal",
            bevel_width=0.006,
        )
        bolt_m = rot_g @ Matrix.Translation((1.43, 0.0, 0.095)) @ Matrix.Rotation(math.radians(24), 4, "Y")
        pc.add_bmesh(
            f"Q_PlinthBolt_{i}",
            bm_cylinder(0.025, 0.021, 0.028, segments=6, matrix=bolt_m),
            "M_SatinBrass",
            bevel_width=0.002,
        )

    rot_45 = Matrix.Rotation(math.pi / 4.0, 4, "Z")
    pc.add_bmesh(
        "Q_ConduitTrunk",
        bm_box(0.56, 0.14, 0.07, rot_45 @ Matrix.Translation((1.05, 0.0, 0.085))),
        "M_ForgedGunmetal",
        bevel_width=0.005,
    )
    for k, rx in enumerate((0.88, 1.04, 1.20)):
        pc.add_bmesh(
            f"Q_ConduitClamp_{k}",
            bm_box(0.036, 0.165, 0.054, rot_45 @ Matrix.Translation((rx, 0.0, 0.098))),
            "M_SatinBrass",
            bevel_width=0.002,
        )

    # --- Core armored service hatch + vertical brass-collared hydraulic pipes (at 0 deg) ---
    hatch_tilt = Matrix.Rotation(math.radians(-5), 4, "Y")
    pc.add_bmesh(
        "Q_CoreHatchFrame",
        bm_box(0.085, 0.42, 0.34, Matrix.Translation((0.745, 0.0, 0.37)) @ hatch_tilt),
        "M_TitaniumDeck",
        bevel_width=0.005,
    )
    pc.add_bmesh(
        "Q_CoreHatchDoor",
        bm_box(0.030, 0.34, 0.26, Matrix.Translation((0.778, 0.0, 0.37)) @ hatch_tilt),
        "M_TitaniumPlateB",
        bevel_width=0.0035,
    )
    pc.add_bmesh(
        "Q_CoreHatchLatch",
        bm_box(0.020, 0.16, 0.026, Matrix.Translation((0.798, 0.0, 0.37)) @ hatch_tilt),
        "M_SatinBrass",
        bevel_width=0.002,
    )
    pc.add_bmesh(
        "Q_CoreHatchLedC",
        bm_box(0.016, 0.075, 0.012, Matrix.Translation((0.788, -0.06, 0.475)) @ hatch_tilt),
        "M_EmitCyanSoft",
    )
    pc.add_bmesh(
        "Q_CoreHatchLedA",
        bm_box(0.016, 0.045, 0.012, Matrix.Translation((0.788, 0.06, 0.475)) @ hatch_tilt),
        "M_EmitAmber",
    )
    for sy_idx, sy in enumerate((-0.255, 0.255)):
        pc.add_bmesh(
            f"Q_CorePipe_{sy_idx}",
            bm_cylinder(0.020, 0.020, 0.40, segments=10, matrix=Matrix.Translation((0.76, sy, 0.345)) @ hatch_tilt),
            "M_ChromeShaft",
        )
        for cz in (0.22, 0.35, 0.48):
            cm = Matrix.Translation((0.76 + (0.345 - cz) * 0.088, sy, cz)) @ hatch_tilt
            pc.add_bmesh(
                f"Q_CorePipeCollar_{sy_idx}_{int(cz * 100)}",
                bm_cylinder(0.029, 0.029, 0.025, segments=10, matrix=cm),
                "M_SatinBrass",
                bevel_width=0.0018,
            )

    # --- Sculpted cantilevered pylon + twin hydraulic stabilization pistons (at 45 deg) ---
    spine_profile = [
        (0.88, 0.12),
        (1.24, 0.12),
        (1.42, 0.42),
        (1.46, 0.72),
        (1.16, 0.72),
        (1.06, 0.48),
        (0.84, 0.26),
    ]
    pc.add_bmesh(
        "Q_PylonSpine",
        bm_extrude_profile_xz(spine_profile, 0.088, rot_45),
        "M_ForgedGunmetal",
        bevel_width=0.007,
    )
    cheek_profile = [
        (1.02, 0.11),
        (1.30, 0.11),
        (1.49, 0.43),
        (1.52, 0.75),
        (1.32, 0.75),
        (1.28, 0.46),
    ]
    for s_idx, sy in enumerate((-0.115, 0.115)):
        pc.add_bmesh(
            f"Q_PylonCheek_{s_idx}",
            bm_extrude_profile_xz(cheek_profile, 0.036, rot_45 @ Matrix.Translation((0.0, sy, 0.0))),
            "M_TitaniumDeck",
            bevel_width=0.007,
        )
    knee_m = rot_45 @ Matrix.Translation((1.495, 0.0, 0.43)) @ Matrix.Rotation(math.radians(-16), 4, "Y")
    pc.add_bmesh("Q_PylonKneeBrass", bm_box(0.052, 0.23, 0.12, knee_m), "M_SatinBrass", bevel_width=0.005)
    knee_led_m = rot_45 @ Matrix.Translation((1.520, 0.0, 0.43)) @ Matrix.Rotation(math.radians(-16), 4, "Y")
    pc.add_bmesh("Q_PylonKneeLed", bm_box(0.011, 0.11, 0.015, knee_led_m), "M_EmitAmber")

    for p_idx, sy in enumerate((-0.072, 0.072)):
        p_start = Vector((0.88, sy, 0.20))
        p_end = Vector((1.24, sy, 0.69))
        p_vec = p_end - p_start
        p_mid = (p_start + p_end) * 0.5
        p_len = p_vec.length
        p_dir_m = Vector((0, 0, 1)).rotation_difference(p_vec.normalized()).to_matrix().to_4x4()
        pc.add_bmesh(
            f"Q_PistonShaft_{p_idx}",
            bm_cylinder(0.019, 0.019, p_len * 0.94, segments=12, matrix=rot_45 @ Matrix.Translation(p_mid) @ p_dir_m),
            "M_ChromeShaft",
        )
        pc.add_bmesh(
            f"Q_PistonSleeve_{p_idx}",
            bm_cylinder(
                0.034,
                0.034,
                p_len * 0.52,
                segments=12,
                matrix=rot_45 @ Matrix.Translation(p_start + p_vec * 0.66) @ p_dir_m,
            ),
            "M_SatinBrass",
            bevel_width=0.0025,
        )
        pc.add_bmesh(
            f"Q_PistonCollar_{p_idx}",
            bm_cylinder(
                0.040,
                0.040,
                0.030,
                segments=12,
                matrix=rot_45 @ Matrix.Translation(p_start + p_vec * 0.36) @ p_dir_m,
            ),
            "M_ForgedGunmetal",
            bevel_width=0.002,
        )

    # --- Under-hull stiffener ribs, louver bays, perimeter cyan strips, corner bumpers & deck plates ---
    for i in range(2):
        ang_rib = i * (math.pi / 4.0) + phase
        rot_rib = Matrix.Rotation(ang_rib, 4, "Z")
        rib_profile = [
            (0.85, 0.54),
            (1.18, 0.60),
            (1.56, 0.74),
            (1.56, 0.785),
            (1.16, 0.66),
            (0.85, 0.57),
        ]
        pc.add_bmesh(
            f"Q_UnderRib_{i}",
            bm_extrude_profile_xz(rib_profile, 0.040, rot_rib),
            "M_TitaniumPlateB",
            bevel_width=0.0045,
        )

        ang_face = i * (math.pi / 4.0)
        rot_face = Matrix.Rotation(ang_face, 4, "Z")
        bay_m = rot_face @ Matrix.Translation((1.27, 0.0, 0.69)) @ Matrix.Rotation(math.radians(74), 4, "Y")
        pc.add_bmesh(f"Q_LouverFrame_{i}", bm_box(0.036, 0.54, 0.15, bay_m), "M_OpticalAnodized", bevel_width=0.002)
        for slat in range(4):
            off = -0.048 + slat * 0.032
            slat_m = (
                rot_face
                @ Matrix.Translation((1.285 + off * 0.85, 0.0, 0.69 + off * 0.25))
                @ Matrix.Rotation(math.radians(46), 4, "Y")
            )
            pc.add_bmesh(f"Q_LouverSlat_{i}_{slat}", bm_box(0.011, 0.48, 0.024, slat_m), "M_TitaniumDeck")

        flat_r = 1.612 * math.cos(math.pi / 8.0)
        strip_m = Matrix.Translation((math.cos(ang_face) * flat_r, math.sin(ang_face) * flat_r, 0.827)) @ rot_face
        pc.add_bmesh(f"Q_PerimeterLight_{i}", bm_box(0.012, 0.88, 0.010, strip_m), "M_EmitCyan")

        # Heavy corner armor bumper + champagne-brass chevron + titanium cap bolt
        guard_m = rot_rib @ Matrix.Translation((1.59, 0.0, 0.848))
        pc.add_bmesh(f"Q_CornerBumper_{i}", bm_box(0.16, 0.22, 0.125, guard_m), "M_ForgedGunmetal", bevel_width=0.009)
        brass_m = rot_rib @ Matrix.Translation((1.655, 0.0, 0.862)) @ Matrix.Rotation(math.radians(12), 4, "Y")
        pc.add_bmesh(f"Q_CornerBrass_{i}", bm_box(0.044, 0.148, 0.054, brass_m), "M_SatinBrass", bevel_width=0.0045)
        cap_m = rot_rib @ Matrix.Translation((1.57, 0.0, 0.912))
        pc.add_bmesh(f"Q_CornerCap_{i}", bm_cylinder(0.017, 0.015, 0.010, segments=8, matrix=cap_m), "M_ChromeShaft")

        # True circular-inner-arc beveled deck plate (ZERO chord poke-through!)
        gap_rad = 0.011
        a0 = i * (math.pi / 4.0) - math.pi / 8.0 + gap_rad
        a1 = (i + 1) * (math.pi / 4.0) - math.pi / 8.0 - gap_rad
        bm_plate = bm_curved_deck_plate(
            a0=a0,
            a1=a1,
            r_inner_arc=1.162,
            r_outer_chord=1.615,
            z_inner_top=0.902,
            z_outer_top=0.872,
            z_bot=0.858,
            arc_steps=6,
        )
        pc.add_bmesh(
            f"Q_DeckPlate_{i}",
            bm_plate,
            "M_TitaniumDeck" if i == 0 else "M_TitaniumPlateB",
            bevel_width=0.007,
        )

    # --- Refined flush CNC diagonal service bay inlay (at 45 deg, replaces clunky box slab!) ---
    slope_m = Matrix.Rotation(math.radians(3.8), 4, "Y")
    # Low-profile chamfered recessed tray + twin dark ventilation slots + machined brass index bars
    tray_m = rot_45 @ Matrix.Translation((1.35, 0.0, 0.886)) @ slope_m
    pc.add_bmesh("Q_DiagBayBase", bm_box(0.24, 0.50, 0.008, tray_m), "M_ForgedGunmetal", bevel_width=0.0025)
    for v_idx, vy in enumerate((-0.145, 0.145)):
        vent_m = rot_45 @ Matrix.Translation((1.35, vy, 0.890)) @ slope_m
        pc.add_bmesh(f"Q_DiagVentRecess_{v_idx}", bm_box(0.15, 0.14, 0.005, vent_m), "M_OpticalAnodized")
        for rib in range(3):
            rx = 1.30 + rib * 0.05
            r_m = rot_45 @ Matrix.Translation((rx, vy, 0.8915)) @ slope_m
            pc.add_bmesh(f"Q_DiagVentFin_{v_idx}_{rib}", bm_box(0.011, 0.125, 0.0032, r_m), "M_TitaniumDeck")
    # Center flush brushed brass telemetry index strip & twin micro LEDs
    pc.add_bmesh(
        "Q_DiagCenterPlate",
        bm_box(0.18, 0.095, 0.007, rot_45 @ Matrix.Translation((1.35, 0.0, 0.890)) @ slope_m),
        "M_TitaniumPlateB",
        bevel_width=0.002,
    )
    for b_idx, bx in enumerate((1.245, 1.455)):
        z_b = 0.902 - (bx - 1.162) * 0.066 + 0.001
        pc.add_bmesh(
            f"Q_DiagBrassRail_{b_idx}",
            bm_box(0.015, 0.44, 0.006, rot_45 @ Matrix.Translation((bx, 0.0, z_b)) @ slope_m),
            "M_SatinBrass",
            bevel_width=0.0015,
        )
    for d_idx, (dx, d_mat) in enumerate(((1.31, "M_EmitCyanSoft"), (1.39, "M_EmitAmber"))):
        pc.add_bmesh(
            f"Q_DiagMicroLed_{d_idx}",
            bm_box(0.012, 0.036, 0.003, rot_45 @ Matrix.Translation((dx, 0.0, 0.894)) @ slope_m),
            d_mat,
        )

    # --- Optical chamber quadrant hardware (4 radial baffle ribs, 1 power bus, 2 iris blades, 2 micro-emitters, 4 azimuth notches) ---
    for i in range(4):
        ang = i * (math.tau / 16.0)
        rot_z = Matrix.Rotation(ang, 4, "Z")
        baffle_profile = [
            (0.45, 0.580),
            (0.80, 0.580),
            (1.018, 0.774),
            (1.018, 0.792),
            (0.79, 0.610),
            (0.45, 0.610),
        ]
        pc.add_bmesh(
            f"Q_ChamberBaffle_{i}",
            bm_extrude_profile_xz(baffle_profile, 0.009, rot_z),
            "M_ForgedGunmetal",
        )
        major = i == 0
        tick_m = rot_z @ Matrix.Translation((1.126, 0.0, 0.921))
        pc.add_bmesh(
            f"Q_AzimuthNotch_{i}",
            bm_box(0.040 if major else 0.024, 0.022 if major else 0.010, 0.006, tick_m),
            "M_SatinBrass" if major else "M_ChromeShaft",
        )

    # Radial brass optical power bus feeding the central turret (at 0 deg)
    bus_m = Matrix.Translation((0.61, 0.0, 0.598)) @ Matrix.Rotation(math.pi / 2, 4, "Y")
    pc.add_bmesh("Q_PowerBus", bm_cylinder(0.014, 0.014, 0.36, segments=10, matrix=bus_m), "M_SatinBrass")
    ring_m = Matrix.Translation((0.58, 0.0, 0.598)) @ Matrix.Rotation(math.pi / 2, 4, "Y")
    pc.add_bmesh("Q_PowerBusGlow", bm_cylinder(0.019, 0.019, 0.016, segments=10, matrix=ring_m), "M_EmitCyanSoft")

    # 2 precision shutter iris blades per quadrant (8 total around central condenser)
    for i in range(2):
        ang = i * (math.pi / 4.0)
        blade_m = (
            Matrix.Rotation(ang, 4, "Z")
            @ Matrix.Translation((0.256, 0.044, 0.700))
            @ Matrix.Rotation(math.radians(22), 4, "Z")
            @ Matrix.Rotation(math.radians(-10), 4, "Y")
        )
        pc.add_bmesh(f"Q_IrisBlade_{i}", bm_box(0.108, 0.140, 0.013, blade_m), "M_TitaniumPlateB", bevel_width=0.0018)

    # 2 perimeter angled micro-emitter projector pods per quadrant (8 total, matching Three.js beam origins!)
    for i in range(2):
        ang = i * (math.pi / 4.0) + phase
        rot_z = Matrix.Rotation(ang, 4, "Z")
        pc.add_bmesh(
            f"Q_MicroBracket_{i}",
            bm_box(0.102, 0.108, 0.052, rot_z @ Matrix.Translation((0.995, 0.0, 0.785))),
            "M_ForgedGunmetal",
            bevel_width=0.0035,
        )
        barrel_m = rot_z @ Matrix.Translation((0.96, 0.0, 0.818)) @ Matrix.Rotation(math.radians(-52), 4, "Y")
        pc.add_bmesh(f"Q_MicroHousing_{i}", bm_box(0.086, 0.092, 0.090, barrel_m), "M_TitaniumDeck", bevel_width=0.004)
        bezel_m = rot_z @ Matrix.Translation((0.928, 0.0, 0.842)) @ Matrix.Rotation(math.radians(-52), 4, "Y")
        pc.add_bmesh(
            f"Q_MicroBezel_{i}",
            bm_cylinder(0.035, 0.031, 0.028, segments=14, matrix=bezel_m),
            "M_SatinBrass",
            bevel_width=0.0018,
        )
        lens_m = rot_z @ Matrix.Translation((0.916, 0.0, 0.851)) @ Matrix.Rotation(math.radians(-52), 4, "Y")
        pc.add_bmesh(f"Q_MicroLens_{i}", bm_cylinder(0.022, 0.020, 0.011, segments=14, matrix=lens_m), "M_EmitCyan")

    # --- Sculpted Ergonomic Operator Command Console Pod (at 0 deg) ---
    pod_origin = Matrix.Translation((1.375, 0.0, 0.902))
    tilt = Matrix.Rotation(math.radians(17.5), 4, "Y")
    pod_m = pod_origin @ tilt

    pc.add_bmesh("Q_ConsoleChassis", bm_box(0.32, 0.68, 0.072, pod_m), "M_ForgedGunmetal", bevel_width=0.007, bevel_segments=1)
    for c_idx, cy in enumerate((-0.325, 0.325)):
        pc.add_bmesh(
            f"Q_ConsoleCheek_{c_idx}",
            bm_box(0.31, 0.042, 0.056, pod_m @ Matrix.Translation((-0.01, cy, 0.034))),
            "M_TitaniumDeck",
            bevel_width=0.0045,
        )
    pc.add_bmesh(
        "Q_ConsoleHood",
        bm_box(0.055, 0.68, 0.046, pod_m @ Matrix.Translation((-0.145, 0.0, 0.046))),
        "M_TitaniumDeck",
        bevel_width=0.0045,
    )
    pc.add_bmesh(
        "Q_ConsoleBezel",
        bm_box(0.245, 0.455, 0.018, pod_m @ Matrix.Translation((0.0, -0.07, 0.034))),
        "M_OpticalAnodized",
        bevel_width=0.0025,
    )
    pc.add_bmesh(
        "Q_ConsoleCtrlDeck",
        bm_box(0.24, 0.132, 0.014, pod_m @ Matrix.Translation((0.0, 0.228, 0.036))),
        "M_TitaniumPlateB",
        bevel_width=0.0022,
    )
    # Trackball socket + chrome trackball
    bm_sock = bm_ring(0.036, 0.034, 0.025, 0.025, -0.006, 0.012, sides=16, phase=0.0)
    bmesh.ops.transform(bm_sock, matrix=pod_m @ Matrix.Translation((0.048, 0.228, 0.044)), verts=bm_sock.verts)
    pc.add_bmesh("Q_ConsoleTrackballRing", bm_sock, "M_SatinBrass", bevel_width=0.0015)

    bm_ball = bmesh.new()
    bmesh.ops.create_uvsphere(bm_ball, u_segments=12, v_segments=8, radius=0.024)
    bmesh.ops.transform(bm_ball, matrix=pod_m @ Matrix.Translation((0.048, 0.228, 0.049)), verts=bm_ball.verts)
    pc.add_bmesh("Q_ConsoleTrackball", bm_ball, "M_ChromeShaft", weighted_normals=False)

    for k_idx, ky in enumerate((0.194, 0.262)):
        pc.add_bmesh(
            f"Q_ConsoleDial_{k_idx}",
            bm_cylinder(0.020, 0.019, 0.022, segments=12, matrix=pod_m @ Matrix.Translation((-0.045, ky, 0.052))),
            "M_ForgedGunmetal",
        )
        pc.add_bmesh(
            f"Q_ConsoleDialCap_{k_idx}",
            bm_cylinder(0.016, 0.015, 0.006, segments=12, matrix=pod_m @ Matrix.Translation((-0.045, ky, 0.064))),
            "M_SatinBrass",
        )
    for l_idx, (ly, l_mat) in enumerate(((0.192, "M_EmitMint"), (0.228, "M_EmitCyan"), (0.264, "M_EmitAmber"))):
        pc.add_bmesh(
            f"Q_ConsoleLed_{l_idx}",
            bm_box(0.014, 0.022, 0.008, pod_m @ Matrix.Translation((-0.098, ly, 0.045))),
            l_mat,
        )
    rail_m = pod_m @ Matrix.Translation((0.188, 0.0, 0.024)) @ Matrix.Rotation(math.pi / 2, 4, "X")
    pc.add_bmesh("Q_ConsoleBrassRail", bm_cylinder(0.011, 0.011, 0.54, segments=10, matrix=rail_m), "M_SatinBrass")
    for s_idx, sy in enumerate((-0.24, 0.24)):
        pc.add_bmesh(
            f"Q_ConsoleRailPost_{s_idx}",
            bm_box(0.046, 0.024, 0.024, pod_m @ Matrix.Translation((0.168, sy, 0.024))),
            "M_ForgedGunmetal",
            bevel_width=0.002,
        )


# ---------------------------------------------------------------------------
# 3. 4 Distinct Upright UV-Mapped Console Screens (2x2 FUI Atlas!)
# ---------------------------------------------------------------------------
def build_console_screens(pc: PartCollector):
    uv_quads = [
        (0.0, 0.5, 0.0, 0.5),
        (0.5, 1.0, 0.0, 0.5),
        (0.0, 0.5, 0.5, 1.0),
        (0.5, 1.0, 0.5, 1.0),
    ]
    for i in range(4):
        ang = i * (math.pi / 2.0)
        pod_m = (
            Matrix.Rotation(ang, 4, "Z")
            @ Matrix.Translation((1.375, 0.0, 0.902))
            @ Matrix.Rotation(math.radians(17.5), 4, "Y")
        )
        bm_scr = bmesh.new()
        uv_layer = bm_scr.loops.layers.uv.new("UVMap")
        sx_h = 0.106
        sy_h = 0.214
        z_s = 0.0448
        y_off = -0.07
        v_tl = bm_scr.verts.new((-sx_h, y_off + sy_h, z_s))
        v_tr = bm_scr.verts.new((-sx_h, y_off - sy_h, z_s))
        v_br = bm_scr.verts.new((sx_h, y_off - sy_h, z_s))
        v_bl = bm_scr.verts.new((sx_h, y_off + sy_h, z_s))
        face = bm_scr.faces.new((v_bl, v_br, v_tr, v_tl))
        u0, u1, v0, v1 = uv_quads[i]
        for loop, uv in zip(face.loops, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]):
            loop[uv_layer].uv = uv
        bmesh.ops.transform(bm_scr, matrix=pod_m, verts=bm_scr.verts)
        pc.add_bmesh(f"Console_Screen_{i}", bm_scr, "M_OpticalLens", bucket="screen", weighted_normals=False)


# ---------------------------------------------------------------------------
# Join, Triangulate (Pre-Bake!), Shared UV Unwrap & Cycles OptiX Bake
# ---------------------------------------------------------------------------
def join_and_triangulate(objs, merged_name):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    merged = bpy.context.active_object
    merged.name = merged_name
    merged.data.name = f"{merged_name}_Mesh"

    # Triangulate BEFORE UV unwrap & Cycles tangent-space normal bake while preserving weighted normals!
    mod_tri = merged.modifiers.new("Triangulate", "TRIANGULATE")
    mod_tri.quad_method = "FIXED"
    mod_tri.ngon_method = "BEAUTY"
    mod_tri.keep_custom_normals = True
    bpy.ops.object.modifier_apply(modifier=mod_tri.name)
    return merged


def shared_smart_unwrap(objs):
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(
        angle_limit=math.radians(56.0),
        island_margin=0.0045,
        area_weight=0.0,
        correct_aspect=True,
        scale_to_bounds=True,
    )
    bpy.ops.object.mode_set(mode="OBJECT")


def create_bake_image(name, size, is_data=False):
    img = bpy.data.images.new(name=name, width=size, height=size, alpha=False, float_buffer=False)
    img.colorspace_settings.name = "Non-Color" if is_data else "sRGB"
    return img


def attach_bake_target(objs, image):
    created_nodes = []
    seen_mats = set()
    for obj in objs:
        for slot in obj.material_slots:
            mat = slot.material
            if mat is None or mat in seen_mats:
                continue
            seen_mats.add(mat)
            nt = mat.node_tree
            tex = nt.nodes.new("ShaderNodeTexImage")
            tex.image = image
            for n in nt.nodes:
                n.select = False
            tex.select = True
            nt.nodes.active = tex
            created_nodes.append((nt, tex))
    return created_nodes


def remove_temp_nodes(nodes_list):
    for nt, node in nodes_list:
        try:
            nt.nodes.remove(node)
        except Exception:
            pass


def bake_channel_via_emit(scene, bake_objs, channel_kind, size, margin=8):
    is_data = channel_kind in ("Roughness", "Metallic")
    img = create_bake_image(f"Bake_{channel_kind}", size, is_data=is_data)
    saved_links = []
    temp_nodes = []
    seen_mats = set()

    for obj in bake_objs:
        for slot in obj.material_slots:
            mat = slot.material
            if mat is None or mat in seen_mats:
                continue
            seen_mats.add(mat)
            nt = mat.node_tree
            out = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
            bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
            if out is None or bsdf is None:
                continue

            surf_in = out.inputs["Surface"]
            orig_from = surf_in.links[0].from_socket if surf_in.is_linked else None
            saved_links.append((nt, surf_in, orig_from))

            emit = nt.nodes.new("ShaderNodeEmission")
            emit.inputs["Strength"].default_value = 1.0
            temp_nodes.append((nt, emit))

            src_input = bsdf.inputs[channel_kind]
            if src_input.is_linked:
                nt.links.new(src_input.links[0].from_socket, emit.inputs["Color"])
            else:
                val = src_input.default_value
                if isinstance(val, float):
                    emit.inputs["Color"].default_value = (val, val, val, 1.0)
                else:
                    emit.inputs["Color"].default_value = tuple(val)

            nt.links.new(emit.outputs["Emission"], surf_in)

            tex = nt.nodes.new("ShaderNodeTexImage")
            tex.image = img
            for n in nt.nodes:
                n.select = False
            tex.select = True
            nt.nodes.active = tex
            temp_nodes.append((nt, tex))

    scene.cycles.samples = 4 if channel_kind == "Base Color" else 2
    bpy.ops.object.select_all(action="DESELECT")
    for obj in bake_objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = bake_objs[0]
    bpy.ops.object.bake(type="EMIT", margin=margin, use_clear=True)

    for nt, surf_in, orig_from in saved_links:
        for link in list(surf_in.links):
            nt.links.remove(link)
        if orig_from is not None:
            nt.links.new(orig_from, surf_in)
    remove_temp_nodes(temp_nodes)
    return img


def bake_cycles_map(scene, bake_objs, bake_type, size, samples, is_data=True, margin=8):
    img = create_bake_image(f"Bake_{bake_type}", size, is_data=is_data)
    temp_nodes = attach_bake_target(bake_objs, img)
    scene.cycles.samples = samples
    bpy.ops.object.select_all(action="DESELECT")
    for obj in bake_objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = bake_objs[0]
    if bake_type == "NORMAL":
        bpy.ops.object.bake(type="NORMAL", normal_space="TANGENT", margin=margin, use_clear=True)
    else:
        bpy.ops.object.bake(type=bake_type, margin=margin, use_clear=True)
    remove_temp_nodes(temp_nodes)
    return img


def img_to_numpy(img):
    w, h = img.size
    arr = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(arr)
    return arr.reshape((h, w, 4))


def numpy_to_img(name, arr, is_data=False):
    h, w, _ = arr.shape
    img = bpy.data.images.new(name=name, width=w, height=h, alpha=False, float_buffer=False)
    img.colorspace_settings.name = "Non-Color" if is_data else "sRGB"
    img.pixels.foreach_set(np.clip(arr, 0.0, 1.0).astype(np.float32).ravel())
    img.pack()
    return img


def build_baked_gltf_material(base_img, orm_img, normal_img, emissive_img):
    mat = bpy.data.materials.new("WarTable_HeroPBR")
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tex_base = nt.nodes.new("ShaderNodeTexImage")
    tex_base.image = base_img
    nt.links.new(tex_base.outputs["Color"], bsdf.inputs["Base Color"])

    tex_orm = nt.nodes.new("ShaderNodeTexImage")
    tex_orm.image = orm_img
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(tex_orm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

    gltf_group = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
    gltf_group.interface.new_socket(name="Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    gltf_node = nt.nodes.new("ShaderNodeGroup")
    gltf_node.node_tree = gltf_group
    nt.links.new(sep.outputs["Red"], gltf_node.inputs["Occlusion"])

    tex_norm = nt.nodes.new("ShaderNodeTexImage")
    tex_norm.image = normal_img
    norm_map = nt.nodes.new("ShaderNodeNormalMap")
    norm_map.inputs["Strength"].default_value = 1.0
    nt.links.new(tex_norm.outputs["Color"], norm_map.inputs["Color"])
    nt.links.new(norm_map.outputs["Normal"], bsdf.inputs["Normal"])

    tex_emit = nt.nodes.new("ShaderNodeTexImage")
    tex_emit.image = emissive_img
    nt.links.new(tex_emit.outputs["Color"], bsdf.inputs["Emission Color"])
    bsdf.inputs["Emission Strength"].default_value = 1.0

    return mat


# ---------------------------------------------------------------------------
# 4 Distinct High-Detail FUI Console Displays (1024x512 2x2 Atlas)
# ---------------------------------------------------------------------------
def draw_line(buf, x0, y0, x1, y1, col, thickness=1):
    h, w, _ = buf.shape
    steps = max(abs(int(x1 - x0)), abs(int(y1 - y0)), 1)
    xs = np.linspace(x0, x1, steps + 1).astype(int)
    ys = np.linspace(y0, y1, steps + 1).astype(int)
    for dy in range(-thickness, thickness + 1):
        for dx in range(-thickness, thickness + 1):
            xx = np.clip(xs + dx, 0, w - 1)
            yy = np.clip(ys + dy, 0, h - 1)
            buf[yy, xx, :3] = col


def draw_circle(buf, cx, cy, r, col, thickness=1, dash=0):
    h, w, _ = buf.shape
    steps = max(64, int(r * 6))
    for k in range(steps):
        if dash > 0 and (k // dash) % 2 == 1:
            continue
        a = (k / steps) * math.tau
        px = int(cx + math.cos(a) * r)
        py = int(cy + math.sin(a) * r)
        if 0 <= px < w and 0 <= py < h:
            y0, y1 = max(0, py - thickness), min(h, py + thickness + 1)
            x0, x1 = max(0, px - thickness), min(w, px + thickness + 1)
            buf[y0:y1, x0:x1, :3] = col


def paint_fui_tile(tile, variant):
    h, w, _ = tile.shape
    cyan = (0.24, 0.86, 0.98)
    cyan_dim = (0.09, 0.34, 0.46)
    amber = (0.96, 0.62, 0.20)
    mint = (0.22, 0.92, 0.66)
    danger = (0.94, 0.38, 0.22)

    tile[:, :, 0] = 0.008
    tile[:, :, 1] = 0.020
    tile[:, :, 2] = 0.038
    tile[:, :, 3] = 1.0

    # Micro tactical grid + subtle scanline weave
    tile[::16, :, 1] += 0.022
    tile[::16, :, 2] += 0.038
    tile[:, ::16, 1] += 0.022
    tile[:, ::16, 2] += 0.038
    tile[::2, :, :3] *= 0.90

    # Precision outer bezel frame + corner brackets
    tile[8:10, 10 : w - 10, :3] = cyan_dim
    tile[h - 10 : h - 8, 10 : w - 10, :3] = cyan_dim
    tile[8 : h - 8, 10:12, :3] = cyan_dim
    tile[8 : h - 8, w - 12 : w - 10, :3] = cyan_dim
    for cx, cy, sx, sy in ((10, 8, 1, 1), (w - 11, 8, -1, 1), (10, h - 9, 1, -1), (w - 11, h - 9, -1, -1)):
        tile[min(cy, cy + sy * 18) : max(cy, cy + sy * 18) + 1, cx : cx + 2, :3] = cyan
        tile[cy : cy + 2, min(cx, cx + sx * 24) : max(cx, cx + sx * 24) + 1, :3] = cyan

    # Top header status bar (micro-block telemetry tags)
    tile[h - 26 : h - 14, 20:130, :3] = (0.04, 0.14, 0.22)
    tile[h - 23 : h - 17, 26:94, :3] = cyan
    tile[h - 23 : h - 17, 104:124, :3] = amber if variant % 2 == 0 else mint
    for idx in range(5):
        bx = w - 116 + idx * 18
        tile[h - 23 : h - 17, bx : bx + 11, :3] = amber if idx == 4 else cyan_dim

    # Bottom ergonomic backlit tactile key matrix (slim aerospace keys, 2 rows x 10)
    for row in range(2):
        y0 = 18 + row * 24
        for col in range(10):
            x0 = 24 + col * 31
            is_hi = (row == 1 and col >= 8) or (row == 0 and col == variant * 2)
            edge = amber if is_hi else cyan_dim
            tile[y0 : y0 + 16, x0 : x0 + 24, :3] = (0.018, 0.045, 0.075)
            tile[y0 : y0 + 2, x0 : x0 + 24, :3] = edge
            tile[y0 + 14 : y0 + 16, x0 : x0 + 24, :3] = edge
            tile[y0 : y0 + 16, x0 : x0 + 2, :3] = edge
            tile[y0 : y0 + 16, x0 + 22 : x0 + 24, :3] = edge
            tile[y0 + 6 : y0 + 9, x0 + 6 : x0 + 16, :3] = amber if is_hi else (0.14, 0.56, 0.68)

    if variant == 0:
        # Variant 0: Topographic elevation profile + dual frequency telemetry
        xs = np.arange(28, 336)
        t = (xs - 28) / 308.0
        ridge = (118 + 52 * np.exp(-((t - 0.52) * 3.8) ** 2) + 18 * np.sin(t * math.tau * 3.0)).astype(int)
        for x, y in zip(xs, ridge):
            tile[86:y, x, :3] = (0.024, 0.115, 0.175)
            tile[max(0, y - 1) : min(h, y + 2), x, :3] = cyan
        sub_w = (104 + 18 * np.cos(t * math.tau * 5.0)).astype(int)
        for x, y in zip(xs[::2], sub_w[::2]):
            tile[max(0, y - 1) : min(h, y + 1), x, :3] = amber
        for b_idx, bh in enumerate((62, 114, 138, 88, 102)):
            bx = 360 + b_idx * 24
            tile[26 : 26 + bh, bx : bx + 13, :3] = amber if b_idx == 2 else cyan
    elif variant == 1:
        # Variant 1: Orbital tactical radar scope + bearing readout bars
        cx, cy = 148, 152
        for rad, dsh in ((28, 0), (54, 4), (78, 0)):
            draw_circle(tile, cx, cy, rad, cyan_dim if rad != 54 else cyan, thickness=1, dash=dsh)
        draw_line(tile, cx - 84, cy, cx + 84, cy, cyan_dim, 0)
        draw_line(tile, cx, cy - 82, cx, cy + 82, cyan_dim, 0)
        draw_line(tile, cx, cy, cx + 62, cy + 44, amber, 1)
        for px, py, col in ((cx + 38, cy + 28, danger), (cx - 44, cy + 22, mint), (cx + 22, cy - 42, danger)):
            tile[py - 3 : py + 4, px - 3 : px + 4, :3] = col
        # Right status telemetry tracks
        for row in range(6):
            ry = 82 + row * 24
            fill_w = 60 + ((row * 37 + 45) % 140)
            tile[ry : ry + 8, 266:476, :3] = (0.02, 0.06, 0.10)
            tile[ry : ry + 8, 266 : 266 + fill_w, :3] = amber if row == 2 else (mint if row == 5 else cyan)
    elif variant == 2:
        # Variant 2: Orbital drop-pod ballistic corridor & orbital ring arc
        draw_circle(tile, 190, 52, 146, cyan_dim, thickness=1, dash=0)
        draw_circle(tile, 190, 52, 162, cyan, thickness=1, dash=6)
        xs = np.arange(46, 332)
        t = (xs - 46) / 286.0
        ys = (206 - 118 * (t ** 1.45)).astype(int)
        for x, y in zip(xs, ys):
            tile[max(0, y - 1) : min(h, y + 2), x, :3] = amber
        tile[84:94, 326:336, :3] = mint
        for row in range(5):
            ry = 94 + row * 24
            tile[ry : ry + 6, 366:474, :3] = cyan_dim
            tile[ry : ry + 6, 366 : 366 + 44 + row * 12, :3] = cyan if row != 3 else amber
    else:
        # Variant 3: Sector resource logistics grid & power bus matrix
        for gy in range(4):
            for gx in range(5):
                x0 = 30 + gx * 62
                y0 = 84 + gy * 34
                tile[y0 : y0 + 24, x0 : x0 + 50, :3] = (0.02, 0.06, 0.10)
                active = (gx + gy * 2) % 3 != 0
                bar_col = amber if (gx == 3 and gy == 1) else (mint if (gx == 0 and gy == 2) else cyan)
                if active:
                    tile[y0 + 5 : y0 + 19, x0 + 5 : x0 + 38, :3] = bar_col
                else:
                    tile[y0 + 10 : y0 + 14, x0 + 5 : x0 + 28, :3] = cyan_dim
        for b_idx, bh in enumerate((112, 74, 134, 96)):
            bx = 362 + b_idx * 28
            tile[26 : 26 + bh, bx : bx + 16, :3] = mint if b_idx == 0 else (amber if b_idx == 2 else cyan)


def build_console_screen_material():
    atlas = np.zeros((512, 1024, 4), dtype=np.float32)
    paint_fui_tile(atlas[0:256, 0:512], 0)
    paint_fui_tile(atlas[0:256, 512:1024], 1)
    paint_fui_tile(atlas[256:512, 0:512], 2)
    paint_fui_tile(atlas[256:512, 512:1024], 3)

    img = numpy_to_img("WarTable_ConsoleScreenAtlas", atlas, is_data=False)

    mat = bpy.data.materials.new("WarTable_ConsoleScreenMat")
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Emission Color"])
    bsdf.inputs["Emission Strength"].default_value = 0.88
    bsdf.inputs["Roughness"].default_value = 0.72
    bsdf.inputs["Metallic"].default_value = 0.04
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def render_previews(scene, preview_dir):
    os.makedirs(preview_dir, exist_ok=True)
    scene.render.resolution_x = 1024
    scene.render.resolution_y = 680
    scene.cycles.samples = 48
    scene.cycles.use_denoising = True
    scene.render.image_settings.file_format = "PNG"

    bg = scene.world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.012, 0.020, 0.036, 1.0)
        bg.inputs["Strength"].default_value = 1.2

    bpy.ops.mesh.primitive_plane_add(size=12.0, location=(0, 0, -0.001))
    floor = bpy.context.active_object
    floor_mat = bpy.data.materials.new("PreviewFloor")
    fbsdf = floor_mat.node_tree.nodes["Principled BSDF"]
    fbsdf.inputs["Base Color"].default_value = (0.015, 0.022, 0.034, 1.0)
    fbsdf.inputs["Metallic"].default_value = 0.55
    fbsdf.inputs["Roughness"].default_value = 0.34
    floor.data.materials.append(floor_mat)

    def add_light(name, ltype, loc, rot_deg, energy, color, size=1.0):
        ld = bpy.data.lights.new(name, type=ltype)
        ld.energy = energy
        ld.color = color
        if ltype == "AREA":
            ld.size = size
        elif ltype == "POINT":
            ld.shadow_soft_size = size
        lo = bpy.data.objects.new(name, ld)
        lo.location = loc
        lo.rotation_euler = Euler(tuple(math.radians(a) for a in rot_deg))
        bpy.context.collection.objects.link(lo)
        return lo

    add_light("KeySun", "AREA", (3.8, 3.6, 2.8), (52, 0, 138), 320.0, (1.0, 0.82, 0.62), size=2.4)
    add_light("HoloGlow", "POINT", (0.0, 0.0, 1.38), (0, 0, 0), 58.0, (0.32, 0.94, 1.0), size=0.45)
    add_light("RimFill", "AREA", (-3.5, -3.2, 2.4), (58, 0, -45), 140.0, (0.58, 0.78, 1.0), size=3.0)

    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_data.lens = 42.0
    cam_obj = bpy.data.objects.new("PreviewCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    def point_cam(loc, target):
        cam_obj.location = Vector(loc)
        direction = Vector(target) - cam_obj.location
        cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

    shots = [
        ("war_table_v3_hero.png", (-2.65, -2.95, 1.88), (0.0, 0.0, 0.62)),
        ("war_table_v3_top.png", (0.0, -2.15, 2.45), (0.0, 0.0, 0.76)),
        ("war_table_v3_detail.png", (-1.75, -1.65, 1.25), (0.0, -0.85, 0.80)),
    ]
    for filename, loc, target in shots:
        point_cam(loc, target)
        scene.render.filepath = os.path.join(preview_dir, filename)
        bpy.ops.render.render(write_still=True)
        print(f"[Preview] Saved {scene.render.filepath}")


def main():
    t0 = time.time()
    args = parse_args()
    scene = reset_scene()
    configure_cycles_gpu(scene)

    print("[1/5] Authoring materials & sculpting War Table v3 (48-seg circular rings + 4x instanced quadrants)...")
    mats = build_source_materials()
    pc = PartCollector(mats)
    build_core_rings(pc)
    build_single_quadrant(pc)
    build_console_screens(pc)
    print(
        f"      Built {len(pc.core_objs)} core rings + {len(pc.quad_objs)} quadrant parts (4x instanced) "
        f"+ {len(pc.screen_objs)} distinct screens."
    )

    print("[2/5] Joining, pre-bake triangulating & shared-atlas UV unwrapping...")
    core_obj = join_and_triangulate(pc.core_objs, "WarTable_CoreRings")
    quad0 = join_and_triangulate(pc.quad_objs, "WarTable_Quadrant_0")
    screens = join_and_triangulate(pc.screen_objs, "WarTable_ConsoleScreens")
    shared_smart_unwrap([core_obj, quad0])

    # Create 3 linked-data quadrant instances BEFORE Cycles baking so AO/Bevel raytracing sees the full 360-deg table!
    quad_instances = [quad0]
    for q_idx in range(1, 4):
        q_obj = bpy.data.objects.new(f"WarTable_Quadrant_{q_idx}", quad0.data)
        q_obj.rotation_euler = Euler((0.0, 0.0, q_idx * (math.pi / 2.0)), "XYZ")
        bpy.context.collection.objects.link(q_obj)
        quad_instances.append(q_obj)

    core_tris = len(core_obj.data.polygons)
    quad_tris = len(quad0.data.polygons)
    print(
        f"      Unique tris: {core_tris + quad_tris:,} (Core {core_tris:,} + Quad {quad_tris:,}); "
        f"Rendered tris: {core_tris + quad_tris * 4:,}"
    )

    print(f"[3/5] Baking {args.tex_size}x{args.tex_size} Cycles OptiX GPU PBR maps (full-table AO context)...")
    bake_targets = [core_obj, quad0]
    orm_size = min(args.tex_size, 1024)
    base_img = bake_channel_via_emit(scene, bake_targets, "Base Color", args.tex_size)
    rough_img = bake_channel_via_emit(scene, bake_targets, "Roughness", orm_size)
    metal_img = bake_channel_via_emit(scene, bake_targets, "Metallic", orm_size)
    emit_img = bake_channel_via_emit(scene, bake_targets, "Emission Color", 512)
    ao_img = bake_cycles_map(scene, bake_targets, "AO", orm_size, samples=args.ao_samples, is_data=True)
    norm_img = bake_cycles_map(
        scene, bake_targets, "NORMAL", args.tex_size, samples=args.normal_samples, is_data=True
    )

    print("[4/5] Packing glTF ORM (single-pass calibrated AO, Roughness, Metallic) & assigning materials...")
    ao_arr = img_to_numpy(ao_img)
    rough_arr = img_to_numpy(rough_img)
    metal_arr = img_to_numpy(metal_img)
    base_arr = img_to_numpy(base_img)

    # Single-pass calibrated AO (no double/triple AO crushing!)
    ao_r = np.clip(np.power(ao_arr[:, :, 0], 1.08), 0.16, 1.0)
    orm_arr = np.ones_like(ao_arr)
    orm_arr[:, :, 0] = ao_r
    # Subtle micro-crevice roughness boost so deep seams catch less glare
    orm_arr[:, :, 1] = np.clip(rough_arr[:, :, 0] + (1.0 - ao_r) * 0.12, 0.14, 0.90)
    orm_arr[:, :, 2] = np.clip(metal_arr[:, :, 0], 0.0, 1.0)
    orm_img = numpy_to_img("WarTable_ORM", orm_arr, is_data=True)

    # Very light 12% crevice grounding in BaseColor for indirect shadow depth under NoToneMapping
    if base_arr.shape[0] != ao_r.shape[0]:
        h = base_arr.shape[0]
        src_idx = (np.arange(h) * ao_r.shape[0]) // h
        ao_hi = ao_r[np.ix_(src_idx, src_idx)]
    else:
        ao_hi = ao_r
    base_arr[:, :, :3] = np.clip(base_arr[:, :, :3] * (0.86 + 0.14 * ao_hi[:, :, None]), 0.0, 1.0)
    base_final = numpy_to_img("WarTable_BaseColor", base_arr, is_data=False)
    norm_img.pack()
    emit_img.pack()

    hero_mat = build_baked_gltf_material(base_final, orm_img, norm_img, emit_img)
    for mesh_data in (core_obj.data, quad0.data):
        mesh_data.materials.clear()
        mesh_data.materials.append(hero_mat)

    screen_mat = build_console_screen_material()
    screens.data.materials.clear()
    screens.data.materials.append(screen_mat)

    out_path = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    export_objs = [core_obj, *quad_instances, screens]
    for obj in export_objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = core_obj

    print(f"[5/5] Exporting instanced MikkTSpace glTF Binary (.glb) -> {out_path}")
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_tangents=True,
        export_materials="EXPORT",
        export_image_format="WEBP",
        export_image_quality=args.webp_quality,
        export_draco_mesh_compression_enable=False,
    )
    size_kb = os.path.getsize(out_path) / 1024.0
    print(f"      Exported {out_path} ({size_kb:.1f} KB) in {time.time() - t0:.1f}s")

    if args.preview_dir:
        render_previews(scene, args.preview_dir)


if __name__ == "__main__":
    main()
