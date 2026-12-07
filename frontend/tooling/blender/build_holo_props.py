"""
Sculpts the 12-asset Commercial Hologram Miniature Prop Library (`holo-props.glb`)
in Blender 5.3 for the Frontline TD War Table tactical diorama.

Pure-geometry zero-texture export (~60-110 KiB .glb) designed for custom GLSL
holographic Fresnel + facet-lit + materialization-sweep shaders:
  1. Holo_HQ_Citadel      - Stepped octagonal command bastion + 4 corner buttresses + comms mast
  2. Holo_HQ_RadarDish    - Parabolic telemetry dish + gimbal + feed tripod (origin at turret pivot)
  3. Holo_HQ_ShieldDome   - Faceted hemisphere protective shield canopy (r=1.0, y>=0)
  4. Holo_Enemy_BreachSpire - 3-pylon clawed breach gate monolith with energy emitter ribs
  5. Holo_Enemy_BreachCore  - Unstable faceted bipyramid core + tilted ring (origin at center)
  6. Holo_Ruin_Relic      - Stepped ancient temple dais + twin broken monolith archway
  7. Holo_Outpost_Tower   - Tapered hexagonal relay tower + sensor observation deck
  8. Holo_Outpost_Scanner - Swept twin-wing radar bar (origin at pivot)
  9. Holo_Ore_Cluster     - Fractured collar + 7 interlocking beveled hexagonal crystal shards
 10. Holo_Forest_Grove    - 3 staggered 3-tier stylized conifer pines
 11. Holo_DropPod         - Heavy beveled orbital re-entry pod + 4 deployed retro-airbrake fins
 12. Holo_AssaultCraft    - Forward-swept twin-wing holographic gunship / recon craft (faces +Z)
"""

import argparse
import math
import os
import sys
import time

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector


def parse_args():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default="holo-props.glb", help="Output .glb path")
    parser.add_argument("--preview-dir", default="", help="Optional Cycles preview dir")
    return parser.parse_args(argv)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    return scene


def new_bm_object(name, bm, flat_shaded=False):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bmesh.ops.triangulate(bm, faces=bm.faces[:], quad_method="BEAUTY", ngon_method="BEAUTY")
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    for poly in mesh.polygons:
        poly.use_smooth = not flat_shaded
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def add_cylinder(bm, r_bot, r_top, z0, z1, segs=8, rot_z=0.0, offset=(0.0, 0.0)):
    h = z1 - z0
    mat = (
        Matrix.Translation((offset[0], offset[1], (z0 + z1) * 0.5))
        @ Euler((0.0, 0.0, rot_z), "XYZ").to_matrix().to_4x4()
    )
    res = bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=segs,
        radius1=r_bot,
        radius2=r_top,
        depth=h,
        matrix=mat,
    )
    return res["verts"]


def add_box(bm, sx, sy, sz, pos=(0.0, 0.0, 0.0), rot=(0.0, 0.0, 0.0)):
    mat = (
        Matrix.Translation(pos)
        @ Euler(rot, "XYZ").to_matrix().to_4x4()
        @ Matrix.Diagonal((sx, sy, sz, 1.0))
    )
    res = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
    return res["verts"]


def add_beveled_prism(bm, r_bot, r_top, z0, z1, segs=6, bevel_w=0.03, rot_z=0.0, offset=(0.0, 0.0)):
    verts = add_cylinder(bm, r_bot, r_top, z0, z1, segs=segs, rot_z=rot_z, offset=offset)
    vert_set = set(verts)
    edges = [e for e in bm.edges if e.verts[0] in vert_set and e.verts[1] in vert_set]
    if bevel_w > 0.0 and edges:
        bmesh.ops.bevel(
            bm,
            geom=edges,
            offset=bevel_w,
            segments=1,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )


def build_hq_citadel():
    bm = bmesh.new()
    # Note: Built in Blender Z-up; glTF export (export_yup=True) maps Blender Z -> glTF +Y.
    # Base octagonal concrete/armor foundation skirt
    add_beveled_prism(bm, 1.0, 0.9, 0.0, 0.16, segs=8, bevel_w=0.025, rot_z=math.pi / 8)
    # Recessed lower deck plate
    add_beveled_prism(bm, 0.84, 0.78, 0.16, 0.28, segs=8, bevel_w=0.02, rot_z=math.pi / 8)
    # Main armored command keep
    add_beveled_prism(bm, 0.64, 0.52, 0.28, 0.56, segs=8, bevel_w=0.025, rot_z=math.pi / 8)
    # Upper recessed command cupola collar + pad
    add_beveled_prism(bm, 0.36, 0.32, 0.56, 0.68, segs=8, bevel_w=0.015, rot_z=math.pi / 8)

    # 4 heavy corner bastion buttresses anchoring the citadel
    for i in range(4):
        ang = i * (math.pi * 0.5) + math.pi / 4
        cx = math.cos(ang) * 0.66
        cy = math.sin(ang) * 0.66
        add_box(bm, 0.34, 0.22, 0.42, pos=(cx, cy, 0.23), rot=(0.0, 0.22, ang))
        # Outer defense turret pod shoulder
        tx = math.cos(ang) * 0.84
        ty = math.sin(ang) * 0.84
        add_beveled_prism(bm, 0.13, 0.1, 0.02, 0.24, segs=6, bevel_w=0.015, offset=(tx, ty))

    # Tall offset communications sensor mast
    add_cylinder(bm, 0.05, 0.028, 0.55, 1.08, segs=6, offset=(-0.22, -0.18))
    add_box(bm, 0.24, 0.035, 0.035, pos=(-0.22, -0.18, 0.94), rot=(0.0, 0.0, 0.4))
    return new_bm_object("Holo_HQ_Citadel", bm, flat_shaded=True)


def build_hq_radar_dish():
    bm = bmesh.new()
    # Gimbal pedestal collar centered at (0, 0, 0) pivot
    add_cylinder(bm, 0.22, 0.16, 0.0, 0.16, segs=10)
    add_box(bm, 0.12, 0.26, 0.24, pos=(0.0, 0.0, 0.24))

    # Tilted parabolic dish built radially then rotated around Y
    dish_bm = bmesh.new()
    segs = 14
    rings = [
        (0.0, 0.06),
        (0.22, 0.09),
        (0.46, 0.19),
        (0.66, 0.34),
    ]
    ring_loops = []
    for r, z in rings:
        if r == 0.0:
            center_v = dish_bm.verts.new((0.0, 0.0, z))
            ring_loops.append([center_v])
        else:
            loop = [
                dish_bm.verts.new((math.cos(i / segs * math.pi * 2) * r, math.sin(i / segs * math.pi * 2) * r, z))
                for i in range(segs)
            ]
            ring_loops.append(loop)
    # Connect rings + give slight thickness rim
    center_v = ring_loops[0][0]
    first_loop = ring_loops[1]
    for i in range(segs):
        dish_bm.faces.new((center_v, first_loop[i], first_loop[(i + 1) % segs]))
    for li in range(1, len(ring_loops) - 1):
        a = ring_loops[li]
        b = ring_loops[li + 1]
        for i in range(segs):
            ni = (i + 1) % segs
            dish_bm.faces.new((a[i], b[i], b[ni], a[ni]))

    bmesh.ops.solidify(dish_bm, geom=dish_bm.faces[:], thickness=0.05)
    # Receiver tripod horn
    for k in range(3):
        ang = k * (math.pi * 2 / 3)
        vx = math.cos(ang) * 0.24
        vy = math.sin(ang) * 0.24
        add_box(dish_bm, 0.035, 0.035, 0.42, pos=(vx, vy, 0.34), rot=(-math.sin(ang) * 0.55, math.cos(ang) * 0.55, 0.0))
    add_cylinder(dish_bm, 0.07, 0.04, 0.46, 0.58, segs=6)

    bmesh.ops.transform(
        dish_bm,
        matrix=Matrix.Translation((0.0, 0.08, 0.36)) @ Euler((0.72, 0.0, 0.0), "XYZ").to_matrix().to_4x4(),
        verts=dish_bm.verts,
    )
    # Merge into main bm
    mesh_tmp = bpy.data.meshes.new("_tmp_dish")
    dish_bm.to_mesh(mesh_tmp)
    dish_bm.free()
    bm.from_mesh(mesh_tmp)
    bpy.data.meshes.remove(mesh_tmp)
    return new_bm_object("Holo_HQ_RadarDish", bm, flat_shaded=True)


def build_hq_shield_dome():
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1.0)
    # Slice strictly to upper hemisphere (z >= -0.02) for crisp dome canopy
    del_verts = [v for v in bm.verts if v.co.z < -0.04]
    bmesh.ops.delete(bm, geom=del_verts, context="VERTS")
    for v in bm.verts:
        if v.co.z < 0.0:
            v.co.z = 0.0
    return new_bm_object("Holo_HQ_ShieldDome", bm, flat_shaded=True)


def build_enemy_breach_spire():
    bm = bmesh.new()
    # Clawed angular foundation plinth
    add_beveled_prism(bm, 0.96, 0.78, 0.0, 0.14, segs=6, bevel_w=0.025)
    # 3 Jagged armored breach pylons leaning inward around the gate aperture
    for i in range(3):
        ang = i * (math.pi * 2 / 3)
        px = math.cos(ang) * 0.52
        py = math.sin(ang) * 0.52
        # Main leaning talon pylon
        mat = (
            Matrix.Translation((px * 0.85, py * 0.85, 0.62))
            @ Euler((0.0, 0.0, ang), "XYZ").to_matrix().to_4x4()
            @ Euler((0.0, -0.24, 0.0), "XYZ").to_matrix().to_4x4()
            @ Matrix.Diagonal((0.18, 0.22, 1.12, 1.0))
        )
        res = bmesh.ops.create_cube(bm, size=1.0, matrix=mat)
        # Taper top of pylon to razor-sharp fang
        for v in res["verts"]:
            if v.co.z > 0.9:
                v.co.x *= 0.45
                v.co.y *= 0.45
        # Radial claw fin buttress at base
        add_box(bm, 0.44, 0.14, 0.34, pos=(math.cos(ang) * 0.68, math.sin(ang) * 0.68, 0.19), rot=(0.0, -0.35, ang))
        # Upper energy emitter rib projecting off outer spine
        add_box(bm, 0.24, 0.09, 0.08, pos=(math.cos(ang) * 0.58, math.sin(ang) * 0.58, 0.64), rot=(0.0, -0.2, ang))
    return new_bm_object("Holo_Enemy_BreachSpire", bm, flat_shaded=True)


def build_enemy_breach_core():
    bm = bmesh.new()
    # Elongated unstable octahedral prism core centered at (0,0,0)
    add_cylinder(bm, 0.44, 0.0, 0.0, 0.68, segs=6)
    add_cylinder(bm, 0.0, 0.44, -0.68, 0.0, segs=6)
    # Continuous hexagonal containment stabilizer ring surrounding core
    ring_bm = bmesh.new()
    segs = 8
    r_maj = 0.66
    r_min = 0.06
    rings = []
    for i in range(segs):
        ang = (i / segs) * math.pi * 2
        cx = math.cos(ang) * r_maj
        cy = math.sin(ang) * r_maj
        rad_dir = Vector((math.cos(ang), math.sin(ang), 0.0))
        up_dir = Vector((0.0, 0.0, 1.0))
        loop = []
        for k in range(4):
            a2 = (k / 4) * math.pi * 2 + math.pi * 0.25
            pt = Vector((cx, cy, 0.0)) + rad_dir * (math.cos(a2) * r_min) + up_dir * (math.sin(a2) * r_min)
            loop.append(ring_bm.verts.new(pt))
        rings.append(loop)
    for i in range(segs):
        a = rings[i]
        b = rings[(i + 1) % segs]
        for k in range(4):
            nk = (k + 1) % 4
            ring_bm.faces.new((a[k], a[nk], b[nk], b[k]))
    bmesh.ops.transform(
        ring_bm,
        matrix=Euler((0.52, 0.36, 0.0), "XYZ").to_matrix().to_4x4(),
        verts=ring_bm.verts,
    )
    tmp = bpy.data.meshes.new("_tmp_core_ring")
    ring_bm.to_mesh(tmp)
    ring_bm.free()
    bm.from_mesh(tmp)
    bpy.data.meshes.remove(tmp)
    return new_bm_object("Holo_Enemy_BreachCore", bm, flat_shaded=True)


def build_ruin_relic():
    bm = bmesh.new()
    # Two-step fractured temple dais
    add_beveled_prism(bm, 0.95, 0.88, 0.0, 0.14, segs=6, bevel_w=0.02)
    add_beveled_prism(bm, 0.72, 0.66, 0.14, 0.26, segs=6, bevel_w=0.02)
    # Twin weathered monolith archway pillars with broken top silhouette
    add_box(bm, 0.22, 0.26, 0.92, pos=(-0.42, 0.0, 0.68), rot=(0.0, 0.06, 0.08))
    add_box(bm, 0.22, 0.26, 0.8, pos=(0.42, 0.0, 0.62), rot=(0.0, -0.05, -0.06))
    # Asymmetric canted lintel arch
    add_box(bm, 1.08, 0.28, 0.18, pos=(-0.06, 0.0, 1.08), rot=(0.0, -0.08, 0.0))
    # Central relic altar pedicel
    add_beveled_prism(bm, 0.22, 0.16, 0.26, 0.44, segs=6, bevel_w=0.015)
    return new_bm_object("Holo_Ruin_Relic", bm, flat_shaded=True)


def build_outpost_tower():
    bm = bmesh.new()
    add_beveled_prism(bm, 0.74, 0.62, 0.0, 0.18, segs=6, bevel_w=0.02)
    add_beveled_prism(bm, 0.44, 0.34, 0.18, 0.86, segs=6, bevel_w=0.02)
    # Flared observation gallery deck
    add_beveled_prism(bm, 0.58, 0.62, 0.82, 0.96, segs=6, bevel_w=0.02)
    add_cylinder(bm, 0.24, 0.2, 0.96, 1.06, segs=8)
    return new_bm_object("Holo_Outpost_Tower", bm, flat_shaded=True)


def build_outpost_scanner():
    bm = bmesh.new()
    add_cylinder(bm, 0.2, 0.18, 0.0, 0.14, segs=8)
    add_box(bm, 1.45, 0.18, 0.14, pos=(0.0, 0.0, 0.14))
    add_box(bm, 0.28, 0.34, 0.2, pos=(-0.64, 0.0, 0.16))
    add_box(bm, 0.28, 0.34, 0.2, pos=(0.64, 0.0, 0.16))
    return new_bm_object("Holo_Outpost_Scanner", bm, flat_shaded=True)


def build_ore_cluster():
    bm = bmesh.new()
    # Fractured rocky mineral collar around cluster base
    add_beveled_prism(bm, 0.76, 0.62, 0.0, 0.14, segs=7, bevel_w=0.02)
    # 7 interlocking faceted hexagonal quartz/amber crystals
    shards = [
        # (offset_x, offset_y, radius, height, tilt_x, tilt_y, rot_z)
        (0.0, 0.0, 0.21, 1.05, 0.08, -0.06, 0.2),
        (0.26, 0.14, 0.16, 0.78, -0.22, 0.28, 1.1),
        (-0.24, 0.18, 0.15, 0.72, -0.26, -0.24, 2.3),
        (0.16, -0.28, 0.14, 0.64, 0.32, 0.18, 0.7),
        (-0.26, -0.22, 0.13, 0.56, 0.28, -0.3, 1.8),
        (0.4, -0.06, 0.11, 0.44, 0.12, 0.44, 2.9),
        (-0.04, 0.38, 0.11, 0.48, -0.42, 0.05, 0.4),
    ]
    for ox, oy, rad, h, tx, ty, rz in shards:
        shard_bm = bmesh.new()
        add_cylinder(shard_bm, rad, rad * 0.74, 0.0, h * 0.74, segs=6, rot_z=rz)
        add_cylinder(shard_bm, rad * 0.74, 0.0, h * 0.74, h, segs=6, rot_z=rz)
        bmesh.ops.transform(
            shard_bm,
            matrix=Matrix.Translation((ox, oy, 0.06)) @ Euler((tx, ty, 0.0), "XYZ").to_matrix().to_4x4(),
            verts=shard_bm.verts,
        )
        tmp = bpy.data.meshes.new("_tmp_shard")
        shard_bm.to_mesh(tmp)
        shard_bm.free()
        bm.from_mesh(tmp)
        bpy.data.meshes.remove(tmp)
    return new_bm_object("Holo_Ore_Cluster", bm, flat_shaded=True)


def build_forest_grove():
    bm = bmesh.new()
    # 3 staggered stylized 3-tier conifer pine trees
    trees = [
        (0.0, 0.16, 1.0, 0.0),
        (-0.36, -0.22, 0.78, 0.5),
        (0.34, -0.18, 0.68, 1.1),
    ]
    for ox, oy, sc, rz in trees:
        # Trunk
        add_cylinder(bm, 0.06 * sc, 0.04 * sc, 0.0, 0.28 * sc, segs=5, offset=(ox, oy))
        # 3 stacked hexagonal pine bough tiers
        tiers = [
            (0.36 * sc, 0.08 * sc, 0.20 * sc, 0.58 * sc),
            (0.28 * sc, 0.06 * sc, 0.44 * sc, 0.82 * sc),
            (0.20 * sc, 0.0, 0.68 * sc, 1.04 * sc),
        ]
        for rb, rt, z0, z1 in tiers:
            add_cylinder(bm, rb, rt, z0, z1, segs=6, rot_z=rz, offset=(ox, oy))
    return new_bm_object("Holo_Forest_Grove", bm, flat_shaded=True)


def build_drop_pod():
    bm = bmesh.new()
    # Heavy hexagonal heat-shield entry nose pointing -Z (downward in local space; runtime orients along flight tangent)
    add_beveled_prism(bm, 0.12, 0.42, 0.0, 0.34, segs=6, bevel_w=0.025)
    # Armored fuselage body
    add_beveled_prism(bm, 0.42, 0.38, 0.34, 0.88, segs=6, bevel_w=0.025)
    # Upper retro-thruster dome + exhaust nozzle bell
    add_beveled_prism(bm, 0.36, 0.24, 0.88, 1.04, segs=6, bevel_w=0.02)
    add_cylinder(bm, 0.14, 0.2, 1.04, 1.18, segs=8)
    # 4 Deployed upper aerodynamic airbrake petal fins
    for i in range(4):
        ang = i * (math.pi * 0.5) + math.pi * 0.25
        fx = math.cos(ang) * 0.46
        fy = math.sin(ang) * 0.46
        add_box(bm, 0.34, 0.06, 0.46, pos=(fx, fy, 0.84), rot=(0.0, -0.58, ang))
    return new_bm_object("Holo_DropPod", bm, flat_shaded=True)


def build_assault_craft():
    bm = bmesh.new()
    # Build centered around origin facing +Y first, then rotate 180 deg around Z
    # so the sculpted mesh faces -Y in Blender, which glTF export_yup=True maps to
    # +Z forward in Three.js (matching War Table flight tangent orientation).
    # Elongated faceted fuselage spine
    add_box(bm, 0.24, 1.05, 0.16, pos=(0.0, 0.02, 0.0))
    # Tapered needle nose prow (+Y prior to Z-180 flip -> +Z in glTF)
    nose_bm = bmesh.new()
    add_cylinder(nose_bm, 0.14, 0.0, 0.0, 0.48, segs=4, rot_z=math.pi / 4)
    bmesh.ops.transform(
        nose_bm,
        matrix=Matrix.Translation((0.0, 0.54, 0.0)) @ Euler((-math.pi / 2, 0.0, 0.0), "XYZ").to_matrix().to_4x4(),
        verts=nose_bm.verts,
    )
    tmp = bpy.data.meshes.new("_tmp_nose")
    nose_bm.to_mesh(tmp)
    nose_bm.free()
    bm.from_mesh(tmp)
    bpy.data.meshes.remove(tmp)

    # Raised cockpit canopy ridge
    add_box(bm, 0.14, 0.42, 0.11, pos=(0.0, 0.18, 0.1), rot=(0.14, 0.0, 0.0))
    # Forward-swept delta wings + vectored twin engine nacelles
    for side in (-1.0, 1.0):
        add_box(bm, 0.72, 0.24, 0.05, pos=(side * 0.42, 0.04, 0.0), rot=(0.0, side * 0.08, side * -0.42))
        add_box(bm, 0.16, 0.52, 0.14, pos=(side * 0.24, -0.34, 0.03))
    # Flip +Y -> -Y so export_yup=True outputs nose-forward along +Z in Three.js.
    bmesh.ops.transform(
        bm,
        matrix=Euler((0.0, 0.0, math.pi), "XYZ").to_matrix().to_4x4(),
        verts=bm.verts,
    )
    return new_bm_object("Holo_AssaultCraft", bm, flat_shaded=True)


def render_contact_preview(scene, out_dir, objs):
    os.makedirs(out_dir, exist_ok=True)
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 16
    scene.cycles.use_denoising = True
    prefs = bpy.context.preferences.addons["cycles"].preferences
    for backend in ("OPTIX", "CUDA"):
        try:
            prefs.compute_device_type = backend
            prefs.get_devices()
            if [d for d in prefs.devices if d.type == backend]:
                for d in prefs.devices:
                    d.use = d.type == backend
                scene.cycles.device = "GPU"
                break
        except Exception:
            continue

    mat = bpy.data.materials.new("HoloPreviewMat")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (0.14, 0.78, 0.96, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.28
    bsdf.inputs["Metallic"].default_value = 0.3
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    # Arrange on 4x3 grid for visual inspection ONLY (undo before export)
    saved_locs = [o.location.copy() for o in objs]
    for idx, obj in enumerate(objs):
        col = idx % 4
        row = idx // 4
        obj.location = Vector(((col - 1.5) * 2.5, (1.0 - row) * 2.5, 0.0))
        obj.data.materials.append(mat)

    light_data = bpy.data.lights.new("Key", type="SUN")
    light_data.energy = 3.2
    light_obj = bpy.data.objects.new("Key", light_data)
    light_obj.rotation_euler = Euler((0.7, 0.4, 0.5), "XYZ")
    bpy.context.collection.objects.link(light_obj)

    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_obj = bpy.data.objects.new("PreviewCam", cam_data)
    cam_obj.location = Vector((0.0, -10.8, 9.2))
    direction = Vector((0.0, 0.0, 0.25)) - cam_obj.location
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.collection.objects.link(cam_obj)
    scene.camera = cam_obj
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 768
    scene.render.filepath = os.path.join(out_dir, "holo_props_contact_sheet.png")
    bpy.ops.render.render(write_still=True)

    bpy.data.objects.remove(cam_obj, do_unlink=True)
    bpy.data.objects.remove(light_obj, do_unlink=True)
    for obj, loc in zip(objs, saved_locs):
        obj.location = loc
        obj.data.materials.clear()


def main():
    t0 = time.time()
    args = parse_args()
    scene = reset_scene()

    objs = [
        build_hq_citadel(),
        build_hq_radar_dish(),
        build_hq_shield_dome(),
        build_enemy_breach_spire(),
        build_enemy_breach_core(),
        build_ruin_relic(),
        build_outpost_tower(),
        build_outpost_scanner(),
        build_ore_cluster(),
        build_forest_grove(),
        build_drop_pod(),
        build_assault_craft(),
    ]

    if args.preview_dir:
        render_contact_preview(scene, args.preview_dir, objs)

    out_path = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objs:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]

    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_texcoords=False,
        export_normals=True,
        export_tangents=False,
        export_materials="NONE",
        export_draco_mesh_compression_enable=False,
    )
    size_kb = os.path.getsize(out_path) / 1024.0
    total_tris = sum(len(o.data.polygons) for o in objs)
    print(f"[HoloProps] Exported {len(objs)} sculpted props ({total_tris} tris, {size_kb:.1f} KB) -> {out_path} in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
