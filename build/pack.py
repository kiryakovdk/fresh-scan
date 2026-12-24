"""Store convolution kernels as signed 8-bit per-channel weights. Compute in float."""
from pathlib import Path
import gzip
import numpy as np
import onnx
from onnx import helper, numpy_helper

def pack(src, dest):
    m = onnx.load(src)
    params = {v.name:v for v in m.graph.initializer}
    extra = []
    converted = set()
    for node in m.graph.node:
        if node.op_type != 'Conv' or node.input[1] in converted: continue
        key = node.input[1]
        if key not in params: continue
        w = numpy_helper.to_array(params[key])
        if w.ndim != 4 or w.size < 512: continue
        scale = np.maximum(np.abs(w).max(axis=(1,2,3))/127,1e-10).astype(np.float32)
        q = np.round(w/scale[:,None,None,None]).clip(-127,127).astype(np.int8)
        zero = np.zeros_like(scale,dtype=np.int8)
        names = [key+'_'+n for n in ('w','scale','zero')]
        m.graph.initializer.remove(params[key])
        m.graph.initializer.extend(numpy_helper.from_array(a,k) for a,k in zip([q,scale,zero],names))
        extra.append(helper.make_node('DequantizeLinear',names,[key],axis=0))
        converted.add(key)
    for node in reversed(extra): m.graph.node.insert(0,node)
    onnx.checker.check_model(m)
    dest.write_bytes(gzip.compress(m.SerializeToString(),compresslevel=6,mtime=0))
    print(dest,dest.stat().st_size)

out = Path(__file__).resolve().parents[1]/'models'
out.mkdir(exist_ok=True)
pack('yoloe-26n-seg.onnx',out/'segment.bin')
pack('produce.onnx',out/'classify.bin')
