"""Rebuild the printable body's UVs as a continuous cylindrical strip.

Select the printable mesh in Blender, then run this script. It corrects that
mesh's UVs in the current scene without importing, exporting, or saving files.
"""

import math

import bpy


def get_active_print_mesh():
    """Use only the active mesh selected manually in Blender."""
    obj = bpy.context.view_layer.objects.active
    if obj is None or obj.type != "MESH" or not obj.select_get():
        raise RuntimeError(
            "Selecciona en Blender la malla imprimible que quieres corregir "
            "y déjala como objeto activo antes de ejecutar el script."
        )
    return obj


def rebuild_cylindrical_uv(obj) -> tuple[int, int]:
    mesh = obj.data
    if not mesh.vertices or not mesh.polygons:
        raise RuntimeError(f'La malla "{obj.name}" no tiene geometría.')

    # Work in world space so the result is independent of GLB axis conversion
    # and object transforms applied by Blender's importer.
    points = [obj.matrix_world @ vertex.co for vertex in mesh.vertices]
    mins = [min(point[axis] for point in points) for axis in range(3)]
    maxs = [max(point[axis] for point in points) for axis in range(3)]
    spans = [maxs[axis] - mins[axis] for axis in range(3)]
    vertical_axis = max(range(3), key=lambda axis: spans[axis])
    if spans[vertical_axis] <= 1e-8:
        raise RuntimeError("No se pudo detectar el eje vertical del cuerpo.")

    radial_axes = [axis for axis in range(3) if axis != vertical_axis]
    center = [(mins[axis] + maxs[axis]) * 0.5 for axis in range(3)]
    angles = []
    heights = []
    for point in points:
        a, b = radial_axes
        angle = math.atan2(point[b] - center[b], point[a] - center[a])
        # Keep this mesh's angular direction explicit. Product3DViewer detects
        # the UV direction per GLB and chooses the matching texture repeat sign,
        # so this convention remains readable without changing other models.
        angles.append((-angle / (2.0 * math.pi)) % 1.0)
        heights.append((point[vertical_axis] - mins[vertical_axis]) / spans[vertical_axis])

    uv_layer = mesh.uv_layers.active
    if uv_layer is None:
        uv_layer = mesh.uv_layers.new(name="UVMap_Print")
    else:
        uv_layer.name = "UVMap_Print"

    # Unwrap each face across the 0/1 seam using the shorter angular interval.
    # UVs are stored per loop, so the seam can have U=0 on one side and U=1
    # on the other without duplicating or changing the mesh geometry.
    loop_u = [0.0] * len(mesh.loops)
    for polygon in mesh.polygons:
        values = [angles[mesh.loops[loop_index].vertex_index] for loop_index in polygon.loop_indices]
        crosses_seam = bool(values) and max(values) - min(values) > 0.5
        for loop_index in polygon.loop_indices:
            value = angles[mesh.loops[loop_index].vertex_index]
            if crosses_seam and value < 0.5:
                value += 1.0
            loop_u[loop_index] = value

    # Keep the angular UV scale intact. Seam faces can have U > 1; the 3D
    # viewer uses RepeatWrapping, so these coordinates wrap correctly. A
    # global normalization here compresses U and makes the first panorama
    # segment (at the 0/1 seam) cover only a small part of the bottle.
    for loop_index, loop in enumerate(mesh.loops):
        uv_layer.data[loop_index].uv = (loop_u[loop_index], heights[loop.vertex_index])

    mesh.update()
    seam_faces = sum(
        1 for polygon in mesh.polygons
        if max(angles[mesh.loops[i].vertex_index] for i in polygon.loop_indices)
        - min(angles[mesh.loops[i].vertex_index] for i in polygon.loop_indices) > 0.5
    )
    return vertical_axis, seam_faces


def main() -> None:
    body = get_active_print_mesh()
    vertical_axis, seam_faces = rebuild_cylindrical_uv(body)

    axis_name = "XYZ"[vertical_axis]
    print("\nUV cilíndricas generadas.")
    print(f"Malla imprimible: {body.name}")
    print(f"Eje vertical detectado: {axis_name}")
    print(f"Caras que cruzan la costura UV: {seam_faces}")
    print("No se importó, exportó ni guardó ningún archivo.\n")


if __name__ == "__main__":
    main()
