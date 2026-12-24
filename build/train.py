"""Train the small crop classifier. See README for the two public parquet files."""
import json
import random
from collections import Counter
import cv2
import numpy as np
import pyarrow.parquet as pq
import torch
from torch import nn
import torchvision

random.seed(125)
torch.manual_seed(125)
torch.set_num_threads(5)
cv2.setNumThreads(1)
classes = ['tomato', 'apple', 'banana', 'orange', 'avocado', 'lemon', 'watermelon', 'other']
mapping = [
    ('tomato', 'tomatoes', 'cherry tomatoes'),
    ('apple - green', 'apple - red', 'apples'),
    ('banana', 'bananas'),
    ('oranges', 'navel orange', 'sugar mandarin'),
    ('avocados',),
    ('lemons', 'lemon'),
    ('watermelons', 'watermelon'),
]
size = 160

def dataset():
    samples = []
    for name in ['fruit30.parquet', 'Fruits-30.parquet']:
        q = pq.ParquetFile(name)
        labels = json.loads(q.schema_arrow.metadata[b'huggingface'])['info']['features']['label']['names']
        for batch in q.iter_batches(batch_size=50):
            for row in batch.to_pylist():
                label = labels[row['label']]
                idx = next((i for i, names in enumerate(mapping) if label in names),7)
                if idx == 7 and random.random() > .19:
                    continue
                img = cv2.imdecode(np.frombuffer(row['image']['bytes'],np.uint8), cv2.IMREAD_COLOR)
                if img is not None:
                    samples.append((cv2.resize(img,(240,240),interpolation=cv2.INTER_AREA)[:,:,::-1].copy(),idx))
    random.shuffle(samples)
    return samples

def crop(im, train):
    if train:
        w = random.randint(115,240)
        h = min(240,int(w*random.uniform(.86,1.15)))
        x, y = (random.randint(0,240-v) for v in [w,h])
        im = im[y:y+h, x:x+w]
        if random.random() < .5:
            im = im[:,::-1]
        if random.random() < .35:
            p = random.randint(44,115)
            im = cv2.resize(im,(p,p),interpolation=cv2.INTER_AREA)
    im = cv2.resize(im,(size,size)).astype(np.float32)/255.
    if train:
        gains = [random.uniform(.92,1.08) for _ in range(3)]
        im = np.clip(im * np.float32(gains) * random.uniform(.78,1.22) + random.uniform(-.06,.06),0,1)
    return im.transpose(2,0,1)

class Normalized(nn.Module):
    def __init__(self):
        super().__init__()
        self.register_buffer('mean',torch.Tensor([.485,.456,.406]).view(1,3,1,1))
        self.register_buffer('std',torch.Tensor([.229,.224,.225]).view(1,3,1,1))
    def forward(self, x):
        return (x-self.mean)/self.std

net = torchvision.models.mobilenet_v3_small(weights='DEFAULT')
features = nn.Sequential(Normalized(),net.features,net.avgpool,nn.Flatten()).eval()

@torch.no_grad()
def extract(rows, train):
    out = []
    for i in range(0,len(rows),48):
        x = torch.from_numpy(np.stack([crop(im,train) for im,_ in rows[i:i+48]]))
        out.append(features(x))
    return torch.cat(out), torch.tensor([idx for _,idx in rows])

if __name__ == '__main__':
    samples = dataset()
    val = samples[::6]
    train = [s for n,s in enumerate(samples) if n%6]
    print(len(train),len(val),Counter(i for _,i in train),flush=True)
    xval, yval = extract(val,False)
    data = []
    for i in range(6):
        data.append(extract(train,i>0))
        print('extracted',i,flush=True)
    X,Y = (torch.cat(a) for a in zip(*data))
    linear = nn.Linear(576,8)
    model = nn.Sequential(nn.Dropout(.22),linear)
    weights = Y.bincount().float().pow(-.65)
    loss = nn.CrossEntropyLoss(weight=weights)
    opt = torch.optim.AdamW(model.parameters(), lr=.003, weight_decay=.06)
    for ep in range(28):
        model.train()
        for batch in torch.randperm(len(Y)).split(128):
            err = loss(model(X[batch]),Y[batch])
            opt.zero_grad()
            err.backward()
            opt.step()
        if ep in (3,9,17,27):
            pred = model.eval()(xval).argmax(1)
            print(ep, (pred==yval).float().mean().item())
            print(torch.bincount(yval*8+pred,minlength=64).reshape(8,8))
    torch.onnx.export(nn.Sequential(features,linear).eval(),torch.zeros(1,3,size,size),'produce.onnx',
                      input_names=['images'],output_names=['logits'],opset_version=17,dynamo=False,
                      dynamic_axes={'images':{0:'batch'},'logits':{0:'batch'}})
