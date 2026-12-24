from ultralytics import YOLOE
import torch
torch.set_num_threads(4)
m=YOLOE("yoloe-26n-seg.pt")
labels=['tomato','apple','banana','orange','avocado','lemon','fruit','lime','watermelon','papaya','mango','pear','grapefruit','peach','bell pepper','onion','kiwi fruit','potato']
m.set_classes(labels,m.get_text_pe(labels))
m.export(format="onnx",imgsz=416,simplify=True,opset=17,dynamic=True,end2end=False)
